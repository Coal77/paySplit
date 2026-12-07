import crypto from 'node:crypto';
import pool from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import { computeNextExpectedSalaryDate } from '../utils/dates.js';
import { getLedgerAccountSummary } from '../utils/ledgerBalance.js';
import {
    createOrGetCustomer,
    assignDedicatedVirtualAccount,
} from './paystackService.js';
import { recordAuditLog } from './auditService.js';
import { dispatchNotification } from './notificationService.js';

function isPaystackSandboxKey() {
    const key = process.env.PAYSTACK_SECRET_KEY?.trim() || '';
    return key.startsWith('sk_test_');
}

function buildDeterministicSandboxAccountNumber(seed, attempt = 0) {
    const hash = crypto
        .createHash('sha256')
        .update(`${seed}:${attempt}`)
        .digest();
    const numeric = hash.readUInt32BE(0) % 100_000_000;
    return `99${String(numeric).padStart(8, '0')}`;
}

function serializeSalaryAccount(row, balance, userMeta = {}) {
    if (!row) {
        return null;
    }

    const expectedSalaryDay = userMeta.expectedSalaryDay ?? null;

    return {
        id: row.id,
        accountNumber: row.account_number,
        accountName: row.account_name,
        bankName: row.bank_name,
        bankCode: row.bank_code,
        currency: row.currency,
        provider: row.provider,
        providerAccountReference: row.provider_account_reference,
        providerCustomerCode: row.provider_customer_code,
        isSandboxFallback: row.provider === 'paystack_sandbox_dva',
        status: row.status,
        postedBalanceKobo: balance.postedBalanceKobo,
        availableBalanceKobo: balance.availableBalanceKobo,
        pendingInflowKobo: balance.pendingInflowKobo,
        pendingOutflowKobo: balance.pendingOutflowKobo,
        expectedSalaryDay,
        nextExpectedSalaryDate: computeNextExpectedSalaryDate(expectedSalaryDay),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

async function fetchSalaryAccountRow(executor, userId) {
    const { rows } = await executor.query(
        `
        SELECT
            sa.id,
            sa.user_id,
            sa.account_number,
            sa.account_name,
            sa.bank_name,
            sa.bank_code,
            sa.provider,
            sa.provider_account_reference,
            sa.provider_customer_code,
            sa.currency,
            sa.status,
            sa.created_at,
            sa.updated_at,
            la.id AS ledger_account_id
        FROM salary_accounts sa
        LEFT JOIN ledger_accounts la
            ON la.salary_account_id = sa.id
            AND la.account_type = 'salary_collection'
        WHERE sa.user_id = $1
        `,
        [userId]
    );

    return rows[0] || null;
}

export async function getSalaryAccountForUser(user) {
    const row = await fetchSalaryAccountRow(pool, user.id);
    if (!row) {
        return {
            salaryAccount: null,
            canProvision: Boolean(user.emailVerified && user.kycStatus === 'approved'),
        };
    }

    const balance = row.ledger_account_id
        ? await getLedgerAccountSummary(pool, row.ledger_account_id)
        : {
              postedBalanceKobo: 0,
              availableBalanceKobo: 0,
              pendingInflowKobo: 0,
              pendingOutflowKobo: 0,
              hasPendingTransactions: false,
          };

    return {
        salaryAccount: serializeSalaryAccount(row, balance, {
            expectedSalaryDay: user.expectedSalaryDay,
        }),
        canProvision: false,
    };
}

async function resolveVirtualAccountFromPaystack(user) {
    const customer = await createOrGetCustomer({
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        phone: user.phoneNumber || undefined,
    });

    try {
        const dva = await assignDedicatedVirtualAccount({
            customerCode: customer.customerCode,
        });

        return {
            provider: 'paystack',
            providerCustomerCode: customer.customerCode,
            providerAccountReference: dva.providerAccountReference,
            accountNumber: dva.accountNumber,
            accountName: dva.accountName,
            bankName: dva.bankName,
            bankCode: dva.bankCode,
            currency: dva.currency || 'NGN',
            status: dva.active ? 'active' : 'pending',
        };
    } catch (err) {
        const isDvaFeatureBlocked =
            err instanceof AppError &&
            err.code === 'PAYMENT_PROVIDER_FEATURE_UNAVAILABLE';

        const allowSandboxFallback =
            isPaystackSandboxKey() || process.env.NODE_ENV === 'test';

        if (!isDvaFeatureBlocked || !allowSandboxFallback) {
            throw err;
        }

        // Paystack Starter (unregistered) test accounts return 403 for Dedicated NUBAN.
        // Anchor a deterministic sandbox virtual account to the real Paystack CUS_... customer.
        const fullName = `${user.firstName} ${user.lastName}`.trim().toUpperCase();
        return {
            provider: 'paystack_sandbox_dva',
            providerCustomerCode: customer.customerCode,
            providerAccountReference: `sandbox_dva_${customer.customerCode}`,
            accountNumber: buildDeterministicSandboxAccountNumber(`${customer.customerCode}:${user.id}`),
            accountName: `PAYSPLIT/${fullName}`,
            bankName: 'Paystack Test Bank (Sandbox)',
            bankCode: '001',
            currency: 'NGN',
            status: 'active',
        };
    }
}

export async function provisionSalaryAccount({ user, ipAddress = null }) {
    // Fast idempotent path if already provisioned
    const existing = await fetchSalaryAccountRow(pool, user.id);
    if (existing) {
        const balance = existing.ledger_account_id
            ? await getLedgerAccountSummary(pool, existing.ledger_account_id)
            : {
                  postedBalanceKobo: 0,
                  availableBalanceKobo: 0,
                  pendingInflowKobo: 0,
                  pendingOutflowKobo: 0,
                  hasPendingTransactions: false,
              };

        return {
            created: false,
            salaryAccount: serializeSalaryAccount(existing, balance, {
                expectedSalaryDay: user.expectedSalaryDay,
            }),
        };
    }

    // Perform external provider HTTP calls outside the DB transaction so we never
    // hold database locks open while waiting on third-party network I/O.
    const provisioned = await resolveVirtualAccountFromPaystack(user);

    const client = await pool.connect();
    let createdRow = null;

    try {
        await client.query('BEGIN');

        // Double-check inside transaction in case of concurrent requests
        const raceExisting = await fetchSalaryAccountRow(client, user.id);
        if (raceExisting) {
            await client.query('ROLLBACK');
            const balance = raceExisting.ledger_account_id
                ? await getLedgerAccountSummary(pool, raceExisting.ledger_account_id)
                : {
                      postedBalanceKobo: 0,
                      availableBalanceKobo: 0,
                      pendingInflowKobo: 0,
                      pendingOutflowKobo: 0,
                      hasPendingTransactions: false,
                  };
            return {
                created: false,
                salaryAccount: serializeSalaryAccount(raceExisting, balance, {
                    expectedSalaryDay: user.expectedSalaryDay,
                }),
            };
        }

        let accountNumber = provisioned.accountNumber;
        let inserted = null;

        // Retry only for rare deterministic sandbox account number collisions
        const maxAttempts = provisioned.provider === 'paystack_sandbox_dva' ? 5 : 1;
        for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
            if (attempt > 0) {
                accountNumber = buildDeterministicSandboxAccountNumber(
                    `${provisioned.providerCustomerCode}:${user.id}`,
                    attempt
                );
            }

            await client.query('SAVEPOINT sp_insert_salary_account');
            try {
                const { rows } = await client.query(
                    `
                    INSERT INTO salary_accounts (
                        user_id,
                        account_number,
                        account_name,
                        bank_name,
                        bank_code,
                        provider,
                        provider_account_reference,
                        provider_customer_code,
                        currency,
                        status
                    )
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                    RETURNING
                        id,
                        user_id,
                        account_number,
                        account_name,
                        bank_name,
                        bank_code,
                        provider,
                        provider_account_reference,
                        provider_customer_code,
                        currency,
                        status,
                        created_at,
                        updated_at
                    `,
                    [
                        user.id,
                        accountNumber,
                        provisioned.accountName,
                        provisioned.bankName,
                        provisioned.bankCode,
                        provisioned.provider,
                        provisioned.providerAccountReference,
                        provisioned.providerCustomerCode,
                        provisioned.currency,
                        provisioned.status,
                    ]
                );
                await client.query('RELEASE SAVEPOINT sp_insert_salary_account');
                inserted = rows[0];
                break;
            } catch (insertErr) {
                await client.query('ROLLBACK TO SAVEPOINT sp_insert_salary_account');
                if (
                    insertErr?.code === '23505' &&
                    insertErr?.constraint === 'salary_accounts_account_number_unique' &&
                    attempt < maxAttempts - 1
                ) {
                    continue;
                }
                throw insertErr;
            }
        }

        // Atomically create the paired double-entry ledger account
        await client.query(
            `
            INSERT INTO ledger_accounts (
                user_id,
                account_type,
                salary_account_id,
                currency,
                normal_balance
            )
            VALUES ($1, 'salary_collection', $2, $3, 'credit')
            `,
            [user.id, inserted.id, inserted.currency]
        );

        await recordAuditLog(client, {
            actorUserId: user.id,
            actorRole: user.role,
            action: 'salary_account.provisioned',
            targetType: 'salary_account',
            targetId: inserted.id,
            ipAddress,
            metadata: {
                provider: inserted.provider,
                bankName: inserted.bank_name,
                providerCustomerCode: inserted.provider_customer_code,
                providerAccountReference: inserted.provider_account_reference,
            },
        });

        await client.query('COMMIT');
        createdRow = inserted;
    } catch (err) {
        await client.query('ROLLBACK');
        if (err?.code === '23505' && err?.constraint === 'salary_accounts_user_id_key') {
            const existingAfterRace = await fetchSalaryAccountRow(pool, user.id);
            if (existingAfterRace) {
                const balance = existingAfterRace.ledger_account_id
                    ? await getLedgerAccountSummary(pool, existingAfterRace.ledger_account_id)
                    : {
                          postedBalanceKobo: 0,
                          availableBalanceKobo: 0,
                          pendingInflowKobo: 0,
                          pendingOutflowKobo: 0,
                          hasPendingTransactions: false,
                      };
                return {
                    created: false,
                    salaryAccount: serializeSalaryAccount(existingAfterRace, balance, {
                        expectedSalaryDay: user.expectedSalaryDay,
                    }),
                };
            }
        }
        throw err;
    } finally {
        client.release();
    }

    await dispatchNotification({
        userId: user.id,
        eventType: 'salary_account_provisioned',
        eventKey: `salary_account_provisioned:${createdRow.id}`,
        title: 'Your salary collection account is ready',
        message: `Your dedicated PaySplit account (${createdRow.bank_name} • ${createdRow.account_number}) is now active. Share it with your employer to automate monthly salary splits.`,
        mandatory: false,
    });

    return {
        created: true,
        salaryAccount: serializeSalaryAccount(
            createdRow,
            {
                postedBalanceKobo: 0,
                availableBalanceKobo: 0,
                pendingInflowKobo: 0,
                pendingOutflowKobo: 0,
                hasPendingTransactions: false,
            },
            { expectedSalaryDay: user.expectedSalaryDay }
        ),
    };
}
