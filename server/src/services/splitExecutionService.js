import crypto from 'node:crypto';
import pool from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import { getLedgerAccountSummary } from '../utils/ledgerBalance.js';
import {
    generateLedgerReference,
    getSystemLedgerAccountId,
    getSalaryCollectionLedgerAccount,
    postLedgerTransaction,
    postReversalTransaction,
} from './ledgerService.js';
import {
    initiateTransfer,
    verifyTransfer,
} from './paystackService.js';
import { recordAuditLog } from './auditService.js';
import { dispatchNotification } from './notificationService.js';
import {
    maskAccountNumber,
    sendSalaryReceivedEmail,
    sendDisbursementReceiptEmail,
    sendFailedTransferAlertEmail,
    sendMonthlySplitSummaryEmail,
} from './emailService.js';

function isLivePaystackSandboxMode() {
    const key = process.env.PAYSTACK_SECRET_KEY?.trim() || '';
    return process.env.NODE_ENV !== 'test' && key.startsWith('sk_test_');
}

function isPaystackSandboxTransferLimitation(err) {
    if (!(err instanceof AppError)) {
        return false;
    }
    const msg = String(err.message || '').toLowerCase();
    return (
        err.code === 'PAYMENT_PROVIDER_FEATURE_UNAVAILABLE' ||
        msg.includes('starter business') ||
        msg.includes('third party payouts') ||
        msg.includes('balance is not enough')
    );
}

/**
 * Pure deterministic calculation of a split rule's requested allocation in kobo.
 * - Fixed rules use `fixedAmountKobo`.
 * - Percentage rules always calculate from the original `baseAmountKobo` using
 *   exact BigInt basis-point math rounded down (floor) so rounding can never
 *   cause total allocations to exceed available funds (PRD FR-15, FR-19).
 */
export function calculateRuleRequestedAmountKobo(rule, baseAmountKobo) {
    const base = BigInt(Math.max(0, Math.trunc(Number(baseAmountKobo || 0))));
    if (base <= 0n) {
        return 0;
    }

    if (rule.ruleType === 'fixed' || rule.rule_type === 'fixed') {
        return Math.max(0, Math.trunc(Number(rule.fixedAmountKobo ?? rule.fixed_amount_kobo ?? 0)));
    }

    const pct = Number(rule.percentage ?? 0);
    const bps = BigInt(Math.round(pct * 100));
    if (bps <= 0n) {
        return 0;
    }

    return Number((base * bps) / 10_000n);
}

/**
 * Computes overall execution status from item outcomes (PRD FR-19).
 */
export function computeOverallSplitStatus(items) {
    if (!Array.isArray(items) || items.length === 0) {
        return 'failed';
    }
    if (items.some((item) => item.status === 'pending')) {
        return 'pending';
    }
    if (items.every((item) => item.status === 'successful')) {
        return 'successful';
    }
    if (items.some((item) => item.status === 'successful')) {
        return 'partially_completed';
    }
    return 'failed';
}

function serializeExecutionSummary(row) {
    return {
        id: row.id,
        userId: row.user_id,
        salaryPaymentId: row.salary_payment_id,
        triggerType: row.trigger_type,
        baseAmountKobo: Number(row.base_amount_kobo),
        allocatedWalletsKobo: Number(row.allocated_wallets_kobo),
        allocatedBeneficiariesKobo: Number(row.allocated_beneficiaries_kobo),
        totalAllocatedKobo:
            Number(row.allocated_wallets_kobo) + Number(row.allocated_beneficiaries_kobo),
        remainingKobo: Number(row.remaining_kobo),
        status: row.status,
        startedAt: row.started_at,
        completedAt: row.completed_at,
        createdAt: row.created_at,
    };
}

function serializeExecutionItem(row) {
    return {
        id: row.id,
        splitExecutionId: row.split_execution_id,
        splitRuleId: row.split_rule_id,
        ruleName: row.rule_name_snapshot,
        destinationType: row.destination_type,
        walletId: row.wallet_id,
        beneficiaryId: row.beneficiary_id,
        destinationLabel: row.destination_label_snapshot,
        ruleType: row.rule_type_snapshot,
        percentage:
            row.percentage_snapshot !== null && row.percentage_snapshot !== undefined
                ? Number(row.percentage_snapshot)
                : null,
        priority: row.priority_snapshot,
        requestedAmountKobo: Number(row.requested_amount_kobo),
        availableBeforeKobo: Number(row.available_before_kobo),
        actualAmountKobo: Number(row.actual_amount_kobo),
        status: row.status,
        skipOrFailureReason: row.skip_or_failure_reason,
        ledgerTransactionId: row.ledger_transaction_id,
        ledgerReference: row.ledger_reference || null,
        transfer: row.transfer_id
            ? {
                  id: row.transfer_id,
                  status: row.transfer_status,
                  provider: row.transfer_provider,
                  providerReference: row.transfer_provider_reference,
                  providerTransferCode: row.transfer_provider_code,
                  retryCount: row.transfer_retry_count,
                  failureReason: row.transfer_failure_reason,
                  lastReconciledAt: row.transfer_last_reconciled_at,
              }
            : null,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

async function fetchUserProfile(executor, userId) {
    const { rows } = await executor.query(
        `
        SELECT
            id,
            first_name,
            last_name,
            email,
            role,
            email_verified,
            kyc_status,
            is_active
        FROM users
        WHERE id = $1
        LIMIT 1
        `,
        [userId]
    );
    const row = rows[0];
    if (!row) {
        return null;
    }
    return {
        id: row.id,
        firstName: row.first_name,
        lastName: row.last_name,
        email: row.email,
        role: row.role,
        emailVerified: row.email_verified,
        kycStatus: row.kyc_status,
        isActive: row.is_active,
    };
}

async function fetchActiveRulesForExecution(executor, userId) {
    const { rows } = await executor.query(
        `
        SELECT
            sr.id,
            sr.name,
            sr.wallet_id,
            sr.beneficiary_id,
            sr.rule_type,
            sr.fixed_amount_kobo,
            sr.percentage,
            sr.priority,
            sr.created_at,
            w.name AS wallet_name,
            w.category AS wallet_category,
            w.status AS wallet_status,
            wla.id AS wallet_ledger_account_id,
            b.name AS beneficiary_name,
            b.category AS beneficiary_category,
            b.bank_name AS beneficiary_bank_name,
            b.account_number AS beneficiary_account_number,
            b.account_name AS beneficiary_account_name,
            b.narration AS beneficiary_narration,
            b.provider_recipient_code AS beneficiary_recipient_code,
            b.status AS beneficiary_status
        FROM split_rules sr
        LEFT JOIN wallets w ON w.id = sr.wallet_id
        LEFT JOIN ledger_accounts wla
            ON wla.wallet_id = w.id AND wla.account_type = 'wallet'
        LEFT JOIN beneficiaries b ON b.id = sr.beneficiary_id
        WHERE sr.user_id = $1
            AND sr.status = 'active'
            AND (
                (sr.wallet_id IS NOT NULL AND w.status = 'active')
                OR (sr.beneficiary_id IS NOT NULL AND b.status = 'active')
            )
        ORDER BY sr.priority ASC, sr.created_at ASC
        `,
        [userId]
    );

    return rows;
}

export async function getSplitExecutionDetail(userId, executionId) {
    const { rows: execRows } = await pool.query(
        `
        SELECT
            id,
            user_id,
            salary_payment_id,
            trigger_type,
            base_amount_kobo,
            allocated_wallets_kobo,
            allocated_beneficiaries_kobo,
            remaining_kobo,
            status,
            started_at,
            completed_at,
            created_at
        FROM split_executions
        WHERE id = $1 AND user_id = $2
        LIMIT 1
        `,
        [executionId, userId]
    );

    if (!execRows[0]) {
        throw new AppError(404, 'SPLIT_EXECUTION_NOT_FOUND', 'Split execution not found.');
    }

    const { rows: itemRows } = await pool.query(
        `
        SELECT
            sei.*,
            lt.reference AS ledger_reference,
            t.id AS transfer_id,
            t.status AS transfer_status,
            t.provider AS transfer_provider,
            t.provider_reference AS transfer_provider_reference,
            t.provider_transfer_code AS transfer_provider_code,
            t.retry_count AS transfer_retry_count,
            t.failure_reason AS transfer_failure_reason,
            t.last_reconciled_at AS transfer_last_reconciled_at
        FROM split_execution_items sei
        LEFT JOIN ledger_transactions lt ON lt.id = sei.ledger_transaction_id
        LEFT JOIN LATERAL (
            SELECT
                id,
                status,
                provider,
                provider_reference,
                provider_transfer_code,
                retry_count,
                failure_reason,
                last_reconciled_at
            FROM transfers
            WHERE split_execution_item_id = sei.id
            ORDER BY created_at DESC
            LIMIT 1
        ) t ON TRUE
        WHERE sei.split_execution_id = $1
        ORDER BY sei.priority_snapshot ASC, sei.created_at ASC
        `,
        [executionId]
    );

    return {
        ...serializeExecutionSummary(execRows[0]),
        items: itemRows.map(serializeExecutionItem),
    };
}

export async function listSplitExecutions(userId, { status = null, triggerType = null, limit = 20, offset = 0 } = {}) {
    const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
    const safeOffset = Math.max(Number(offset) || 0, 0);

    const { rows } = await pool.query(
        `
        SELECT
            se.*,
            COUNT(sei.id)::int AS total_items,
            COUNT(*) FILTER (WHERE sei.status = 'successful')::int AS successful_items,
            COUNT(*) FILTER (WHERE sei.status = 'skipped_insufficient_funds')::int AS skipped_items,
            COUNT(*) FILTER (WHERE sei.status = 'failed')::int AS failed_items,
            COUNT(*) FILTER (WHERE sei.status = 'pending')::int AS pending_items
        FROM split_executions se
        LEFT JOIN split_execution_items sei ON sei.split_execution_id = se.id
        WHERE se.user_id = $1
            AND ($2::text IS NULL OR se.status = $2)
            AND ($3::text IS NULL OR se.trigger_type = $3)
        GROUP BY se.id
        ORDER BY se.created_at DESC
        LIMIT $4 OFFSET $5
        `,
        [userId, status || null, triggerType || null, safeLimit, safeOffset]
    );

    return {
        executions: rows.map((row) => ({
            ...serializeExecutionSummary(row),
            itemCounts: {
                total: row.total_items,
                successful: row.successful_items,
                skipped: row.skipped_items,
                failed: row.failed_items,
                pending: row.pending_items,
            },
        })),
        pagination: {
            limit: safeLimit,
            offset: safeOffset,
            count: rows.length,
        },
    };
}

/**
 * Computes a non-mutating preview of what Run Now will do against the user's
 * current available salary balance (or an optional simulated amount).
 */
export async function previewManualSplit(user, { simulatedAmountKobo = null } = {}) {
    const salaryAccount = await getSalaryCollectionLedgerAccount(pool, user.id);
    const balance = salaryAccount
        ? await getLedgerAccountSummary(pool, salaryAccount.ledger_account_id)
        : {
              postedBalanceKobo: 0,
              availableBalanceKobo: 0,
              pendingOutflowKobo: 0,
              pendingInflowKobo: 0,
          };

    const baseAmountKobo =
        simulatedAmountKobo !== null && simulatedAmountKobo !== undefined
            ? Number(simulatedAmountKobo)
            : balance.availableBalanceKobo;

    const rules = await fetchActiveRulesForExecution(pool, user.id);

    let remaining = baseAmountKobo;
    let projectedWalletsKobo = 0;
    let projectedBeneficiariesKobo = 0;

    const items = rules.map((rule) => {
        const destinationType = rule.wallet_id ? 'wallet' : 'beneficiary';
        const destinationLabel =
            destinationType === 'wallet' ? rule.wallet_name : rule.beneficiary_name;
        const requestedAmountKobo = calculateRuleRequestedAmountKobo(rule, baseAmountKobo);
        const availableBeforeKobo = remaining;

        let projectedStatus = 'will_execute';
        let projectedAmountKobo = 0;
        let reason = null;

        if (requestedAmountKobo <= 0) {
            projectedStatus = 'will_skip_zero_amount';
            reason = 'Calculated allocation rounds down to zero kobo.';
        } else if (remaining < requestedAmountKobo) {
            projectedStatus = 'will_skip_insufficient_funds';
            reason = 'Insufficient remaining balance for the full requested allocation.';
        } else {
            projectedAmountKobo = requestedAmountKobo;
            remaining -= requestedAmountKobo;
            if (destinationType === 'wallet') {
                projectedWalletsKobo += requestedAmountKobo;
            } else {
                projectedBeneficiariesKobo += requestedAmountKobo;
            }
        }

        return {
            splitRuleId: rule.id,
            ruleName: rule.name,
            destinationType,
            destinationId: rule.wallet_id || rule.beneficiary_id,
            destinationLabel,
            ruleType: rule.rule_type,
            fixedAmountKobo:
                rule.fixed_amount_kobo !== null ? Number(rule.fixed_amount_kobo) : null,
            percentage: rule.percentage !== null ? Number(rule.percentage) : null,
            priority: rule.priority,
            requestedAmountKobo,
            availableBeforeKobo,
            projectedAmountKobo,
            projectedStatus,
            reason,
        };
    });

    const canRunNow = Boolean(
        user.emailVerified &&
            user.kycStatus === 'approved' &&
            salaryAccount &&
            salaryAccount.salary_account_status === 'active' &&
            balance.availableBalanceKobo > 0 &&
            rules.length > 0
    );

    return {
        canRunNow,
        isSimulated: simulatedAmountKobo !== null && simulatedAmountKobo !== undefined,
        availableSalaryBalanceKobo: balance.availableBalanceKobo,
        baseAmountKobo,
        projectedWalletsKobo,
        projectedBeneficiariesKobo,
        projectedTotalAllocatedKobo: projectedWalletsKobo + projectedBeneficiariesKobo,
        projectedRemainingKobo: remaining,
        activeRuleCount: rules.length,
        items,
    };
}

async function refreshSplitExecutionSummary(client, splitExecutionId) {
    const { rows: execRows } = await client.query(
        `
        SELECT id, base_amount_kobo
        FROM split_executions
        WHERE id = $1
        FOR UPDATE
        `,
        [splitExecutionId]
    );
    const exec = execRows[0];
    if (!exec) {
        return null;
    }

    const { rows: items } = await client.query(
        `
        SELECT destination_type, actual_amount_kobo, status
        FROM split_execution_items
        WHERE split_execution_id = $1
        `,
        [splitExecutionId]
    );

    let allocatedWalletsKobo = 0;
    let allocatedBeneficiariesKobo = 0;
    for (const item of items) {
        if (item.status === 'successful') {
            if (item.destination_type === 'wallet') {
                allocatedWalletsKobo += Number(item.actual_amount_kobo);
            } else {
                allocatedBeneficiariesKobo += Number(item.actual_amount_kobo);
            }
        }
    }

    const baseAmountKobo = Number(exec.base_amount_kobo);
    const remainingKobo = Math.max(
        0,
        baseAmountKobo - allocatedWalletsKobo - allocatedBeneficiariesKobo
    );
    const nextStatus = computeOverallSplitStatus(items);

    const { rows: updated } = await client.query(
        `
        UPDATE split_executions
        SET
            allocated_wallets_kobo = $1,
            allocated_beneficiaries_kobo = $2,
            remaining_kobo = $3,
            status = $4,
            completed_at = CASE WHEN $5::boolean THEN COALESCE(completed_at, NOW()) ELSE NULL END
        WHERE id = $6
        RETURNING *
        `,
        [
            allocatedWalletsKobo,
            allocatedBeneficiariesKobo,
            remainingKobo,
            nextStatus,
            nextStatus !== 'pending' && nextStatus !== 'processing',
            splitExecutionId,
        ]
    );

    return updated[0];
}

async function callPaystackTransferWithSandboxSupport({
    amountKobo,
    recipientCode,
    reference,
    reason,
}) {
    try {
        return await initiateTransfer({
            amountKobo,
            recipientCode,
            reference,
            reason,
        });
    } catch (err) {
        if (isLivePaystackSandboxMode() && isPaystackSandboxTransferLimitation(err)) {
            return {
                provider: 'paystack_sandbox_transfer',
                transferCode: `TRF_sandbox_${crypto.randomBytes(6).toString('hex')}`,
                reference,
                status: 'successful',
                rawStatus: 'success',
                amountKobo,
                currency: 'NGN',
                isSandboxFallback: true,
            };
        }
        throw err;
    }
}

/**
 * Executes a user's active split rules in strict (priority ASC, created_at ASC)
 * order against available salary collection funds.
 */
export async function executeSplit({
    user,
    triggerType,
    salaryPaymentId = null,
    baseAmountKobo = null,
    idempotencyKey = null,
    ipAddress = null,
}) {
    if (!user.emailVerified || user.kycStatus !== 'approved') {
        throw new AppError(
            403,
            'KYC_REQUIRED',
            'Complete identity verification (KYC) before executing salary splits.'
        );
    }

    const effectiveKey =
        triggerType === 'automatic' && salaryPaymentId
            ? `auto_split:salary_payment:${salaryPaymentId}`
            : idempotencyKey
              ? `manual_split:${user.id}:${idempotencyKey}`
              : `manual_split:${user.id}:${crypto.randomUUID()}`;

    // Phase 1: Atomically lock user's salary account, enforce idempotency & concurrency,
    // verify funds & rules, and create the `processing` execution record.
    let executionId;
    let effectiveBaseAmountKobo;
    let salaryAccount;
    let activeRules;
    let externalPayoutLedgerId;

    const initClient = await pool.connect();
    try {
        await initClient.query('BEGIN');

        // Idempotency fast path
        const { rows: existingExecRows } = await initClient.query(
            `
            SELECT id
            FROM split_executions
            WHERE idempotency_key = $1
            LIMIT 1
            `,
            [effectiveKey]
        );
        if (existingExecRows[0]) {
            await initClient.query('ROLLBACK');
            const detail = await getSplitExecutionDetail(user.id, existingExecRows[0].id);
            return { created: false, execution: detail };
        }

        // Lock user's salary_account row to prevent concurrent splits racing on the same funds
        const { rows: saLockRows } = await initClient.query(
            `
            SELECT
                sa.id AS salary_account_id,
                sa.account_number,
                sa.status AS salary_account_status,
                la.id AS ledger_account_id,
                la.currency
            FROM salary_accounts sa
            INNER JOIN ledger_accounts la
                ON la.salary_account_id = sa.id
                AND la.account_type = 'salary_collection'
            WHERE sa.user_id = $1
            FOR UPDATE OF sa
            `,
            [user.id]
        );

        salaryAccount = saLockRows[0];
        if (!salaryAccount || salaryAccount.salary_account_status !== 'active') {
            throw new AppError(
                400,
                'SALARY_ACCOUNT_REQUIRED',
                'An active dedicated salary collection account is required to run a split.'
            );
        }

        // Prevent overlapping split runs for the same user
        const { rows: inFlightRows } = await initClient.query(
            `
            SELECT id
            FROM split_executions
            WHERE user_id = $1 AND status = 'processing'
            LIMIT 1
            `,
            [user.id]
        );
        if (inFlightRows[0]) {
            throw new AppError(
                409,
                'SPLIT_ALREADY_IN_PROGRESS',
                'A salary split is already in progress for your account. Please wait for it to finish.'
            );
        }

        activeRules = await fetchActiveRulesForExecution(initClient, user.id);
        if (activeRules.length === 0) {
            throw new AppError(
                400,
                'NO_ACTIVE_SPLIT_RULES',
                'You have no active split rules to execute.'
            );
        }

        const balance = await getLedgerAccountSummary(initClient, salaryAccount.ledger_account_id);
        if (balance.availableBalanceKobo <= 0) {
            throw new AppError(
                400,
                'INSUFFICIENT_FUNDS',
                'No available unallocated salary balance is available to split.',
                { availableBalanceKobo: balance.availableBalanceKobo }
            );
        }

        effectiveBaseAmountKobo =
            baseAmountKobo !== null && baseAmountKobo !== undefined
                ? Math.min(Number(baseAmountKobo), balance.availableBalanceKobo)
                : balance.availableBalanceKobo;

        if (effectiveBaseAmountKobo <= 0) {
            throw new AppError(
                400,
                'INSUFFICIENT_FUNDS',
                'No available funds to execute split.'
            );
        }

        externalPayoutLedgerId = await getSystemLedgerAccountId(
            initClient,
            'external_payout',
            salaryAccount.currency || 'NGN'
        );

        const { rows: execInsert } = await initClient.query(
            `
            INSERT INTO split_executions (
                user_id,
                salary_payment_id,
                trigger_type,
                base_amount_kobo,
                remaining_kobo,
                status,
                idempotency_key
            )
            VALUES ($1, $2, $3, $4, $4, 'processing', $5)
            RETURNING id
            `,
            [
                user.id,
                salaryPaymentId,
                triggerType,
                effectiveBaseAmountKobo,
                effectiveKey,
            ]
        );
        executionId = execInsert[0].id;

        await initClient.query('COMMIT');
    } catch (err) {
        await initClient.query('ROLLBACK');
        if (
            err?.code === '23505' &&
            (err?.constraint === 'split_executions_idempotency_key_key' ||
                err?.constraint === 'split_executions_auto_salary_unique')
        ) {
            const { rows: existing } = await pool.query(
                `
                SELECT id FROM split_executions
                WHERE idempotency_key = $1
                    OR ($2::uuid IS NOT NULL AND salary_payment_id = $2 AND trigger_type = 'automatic')
                LIMIT 1
                `,
                [effectiveKey, salaryPaymentId]
            );
            if (existing[0]) {
                const detail = await getSplitExecutionDetail(user.id, existing[0].id);
                return { created: false, execution: detail };
            }
        }
        throw err;
    } finally {
        initClient.release();
    }

    // Phase 2: Process each active rule in strict priority order.
    const postNotifications = [];

    try {
        for (const rule of activeRules) {
            const destinationType = rule.wallet_id ? 'wallet' : 'beneficiary';
            const destinationLabel =
                destinationType === 'wallet' ? rule.wallet_name : rule.beneficiary_name;
            const requestedAmountKobo = calculateRuleRequestedAmountKobo(
                rule,
                effectiveBaseAmountKobo
            );

            // Check authoritative current available balance in the salary collection account
            const currentBalance = await getLedgerAccountSummary(
                pool,
                salaryAccount.ledger_account_id
            );

            if (requestedAmountKobo <= 0 || currentBalance.availableBalanceKobo < requestedAmountKobo) {
                const reason =
                    requestedAmountKobo <= 0
                        ? 'Calculated allocation rounded down to zero kobo.'
                        : 'Skipped — Insufficient available salary funds for full requested allocation.';

                await pool.query(
                    `
                    INSERT INTO split_execution_items (
                        split_execution_id,
                        split_rule_id,
                        rule_name_snapshot,
                        destination_type,
                        wallet_id,
                        beneficiary_id,
                        destination_label_snapshot,
                        rule_type_snapshot,
                        percentage_snapshot,
                        priority_snapshot,
                        requested_amount_kobo,
                        available_before_kobo,
                        actual_amount_kobo,
                        status,
                        skip_or_failure_reason
                    )
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 0, 'skipped_insufficient_funds', $13)
                    `,
                    [
                        executionId,
                        rule.id,
                        rule.name,
                        destinationType,
                        rule.wallet_id,
                        rule.beneficiary_id,
                        destinationLabel,
                        rule.rule_type,
                        rule.percentage,
                        rule.priority,
                        Math.max(1, requestedAmountKobo),
                        currentBalance.availableBalanceKobo,
                        reason,
                    ]
                );
                continue;
            }

            if (destinationType === 'wallet') {
                const walletClient = await pool.connect();
                let ledgerTx = null;
                try {
                    await walletClient.query('BEGIN');

                    const lockedBalance = await getLedgerAccountSummary(
                        walletClient,
                        salaryAccount.ledger_account_id
                    );

                    const { transaction } = await postLedgerTransaction(walletClient, {
                        userId: user.id,
                        txType: 'wallet_allocation',
                        status: 'completed',
                        amountKobo: requestedAmountKobo,
                        currency: salaryAccount.currency || 'NGN',
                        description: `Salary split allocation to wallet "${rule.wallet_name}" (${rule.name})`,
                        idempotencyKey: `split_item:${executionId}:rule:${rule.id}`,
                        reference: generateLedgerReference('PS-WA'),
                        metadata: {
                            splitExecutionId: executionId,
                            splitRuleId: rule.id,
                            walletId: rule.wallet_id,
                            walletName: rule.wallet_name,
                        },
                        enforceDebitAccountId: salaryAccount.ledger_account_id,
                        entries: [
                            {
                                ledgerAccountId: salaryAccount.ledger_account_id,
                                direction: 'debit',
                                amountKobo: requestedAmountKobo,
                            },
                            {
                                ledgerAccountId: rule.wallet_ledger_account_id,
                                direction: 'credit',
                                amountKobo: requestedAmountKobo,
                            },
                        ],
                    });
                    ledgerTx = transaction;

                    await walletClient.query(
                        `
                        INSERT INTO split_execution_items (
                            split_execution_id,
                            split_rule_id,
                            rule_name_snapshot,
                            destination_type,
                            wallet_id,
                            beneficiary_id,
                            destination_label_snapshot,
                            rule_type_snapshot,
                            percentage_snapshot,
                            priority_snapshot,
                            requested_amount_kobo,
                            available_before_kobo,
                            actual_amount_kobo,
                            status,
                            ledger_transaction_id
                        )
                        VALUES ($1, $2, $3, 'wallet', $4, NULL, $5, $6, $7, $8, $9, $10, $9, 'successful', $11)
                        `,
                        [
                            executionId,
                            rule.id,
                            rule.name,
                            rule.wallet_id,
                            destinationLabel,
                            rule.rule_type,
                            rule.percentage,
                            rule.priority,
                            requestedAmountKobo,
                            lockedBalance.availableBalanceKobo,
                            ledgerTx.id,
                        ]
                    );

                    await walletClient.query('COMMIT');
                } catch (walletErr) {
                    await walletClient.query('ROLLBACK');
                    if (walletErr instanceof AppError && walletErr.code === 'INSUFFICIENT_FUNDS') {
                        await pool.query(
                            `
                            INSERT INTO split_execution_items (
                                split_execution_id,
                                split_rule_id,
                                rule_name_snapshot,
                                destination_type,
                                wallet_id,
                                beneficiary_id,
                                destination_label_snapshot,
                                rule_type_snapshot,
                                percentage_snapshot,
                                priority_snapshot,
                                requested_amount_kobo,
                                available_before_kobo,
                                actual_amount_kobo,
                                status,
                                skip_or_failure_reason
                            )
                            VALUES ($1, $2, $3, 'wallet', $4, NULL, $5, $6, $7, $8, $9, $10, 0, 'skipped_insufficient_funds', $11)
                            `,
                            [
                                executionId,
                                rule.id,
                                rule.name,
                                rule.wallet_id,
                                destinationLabel,
                                rule.rule_type,
                                rule.percentage,
                                rule.priority,
                                requestedAmountKobo,
                                walletErr.details?.availableBalanceKobo ?? 0,
                                'Skipped — Insufficient available salary funds for full requested allocation.',
                            ]
                        );
                        continue;
                    }
                    throw walletErr;
                } finally {
                    walletClient.release();
                }

                postNotifications.push({
                    type: 'disbursement_receipt',
                    eventKey: `disbursement_receipt:${ledgerTx.id}`,
                    destinationLabel,
                    destinationType: 'Wallet',
                    amountKobo: requestedAmountKobo,
                    reference: ledgerTx.reference,
                    maskedAccount: null,
                });
            } else {
                // Beneficiary external transfer:
                // Step A — Reserve funds atomically (`pending` ledger tx + `pending` transfer + `pending` item).
                const transferRef = generateLedgerReference('PS-TR');
                const transferKey = `split_transfer:${executionId}:rule:${rule.id}:attempt_0`;

                let reservedItemId;
                let reservedTransferId;
                let reservedLedgerTx;

                const reserveClient = await pool.connect();
                try {
                    await reserveClient.query('BEGIN');

                    const lockedBalance = await getLedgerAccountSummary(
                        reserveClient,
                        salaryAccount.ledger_account_id
                    );

                    const { transaction } = await postLedgerTransaction(reserveClient, {
                        userId: user.id,
                        txType: 'beneficiary_transfer',
                        status: 'pending',
                        amountKobo: requestedAmountKobo,
                        currency: salaryAccount.currency || 'NGN',
                        description: `Salary split transfer to beneficiary "${rule.beneficiary_name}" (${rule.name})`,
                        idempotencyKey: `split_item:${executionId}:rule:${rule.id}`,
                        reference: transferRef,
                        provider: 'paystack',
                        providerReference: transferRef,
                        metadata: {
                            splitExecutionId: executionId,
                            splitRuleId: rule.id,
                            beneficiaryId: rule.beneficiary_id,
                            beneficiaryName: rule.beneficiary_name,
                            bankName: rule.beneficiary_bank_name,
                            maskedAccountNumber: maskAccountNumber(rule.beneficiary_account_number),
                        },
                        enforceDebitAccountId: salaryAccount.ledger_account_id,
                        entries: [
                            {
                                ledgerAccountId: salaryAccount.ledger_account_id,
                                direction: 'debit',
                                amountKobo: requestedAmountKobo,
                            },
                            {
                                ledgerAccountId: externalPayoutLedgerId,
                                direction: 'credit',
                                amountKobo: requestedAmountKobo,
                            },
                        ],
                    });
                    reservedLedgerTx = transaction;

                    const { rows: itemInsert } = await reserveClient.query(
                        `
                        INSERT INTO split_execution_items (
                            split_execution_id,
                            split_rule_id,
                            rule_name_snapshot,
                            destination_type,
                            wallet_id,
                            beneficiary_id,
                            destination_label_snapshot,
                            rule_type_snapshot,
                            percentage_snapshot,
                            priority_snapshot,
                            requested_amount_kobo,
                            available_before_kobo,
                            actual_amount_kobo,
                            status,
                            ledger_transaction_id
                        )
                        VALUES ($1, $2, $3, 'beneficiary', NULL, $4, $5, $6, $7, $8, $9, $10, 0, 'pending', $11)
                        RETURNING id
                        `,
                        [
                            executionId,
                            rule.id,
                            rule.name,
                            rule.beneficiary_id,
                            destinationLabel,
                            rule.rule_type,
                            rule.percentage,
                            rule.priority,
                            requestedAmountKobo,
                            lockedBalance.availableBalanceKobo,
                            reservedLedgerTx.id,
                        ]
                    );
                    reservedItemId = itemInsert[0].id;

                    const { rows: transferInsert } = await reserveClient.query(
                        `
                        INSERT INTO transfers (
                            user_id,
                            beneficiary_id,
                            split_execution_item_id,
                            ledger_transaction_id,
                            amount_kobo,
                            currency,
                            idempotency_key,
                            provider,
                            provider_reference,
                            status
                        )
                        VALUES ($1, $2, $3, $4, $5, $6, $7, 'paystack', $8, 'pending')
                        RETURNING id
                        `,
                        [
                            user.id,
                            rule.beneficiary_id,
                            reservedItemId,
                            reservedLedgerTx.id,
                            requestedAmountKobo,
                            salaryAccount.currency || 'NGN',
                            transferKey,
                            transferRef,
                        ]
                    );
                    reservedTransferId = transferInsert[0].id;

                    await reserveClient.query('COMMIT');
                } catch (reserveErr) {
                    await reserveClient.query('ROLLBACK');
                    if (reserveErr instanceof AppError && reserveErr.code === 'INSUFFICIENT_FUNDS') {
                        await pool.query(
                            `
                            INSERT INTO split_execution_items (
                                split_execution_id,
                                split_rule_id,
                                rule_name_snapshot,
                                destination_type,
                                wallet_id,
                                beneficiary_id,
                                destination_label_snapshot,
                                rule_type_snapshot,
                                percentage_snapshot,
                                priority_snapshot,
                                requested_amount_kobo,
                                available_before_kobo,
                                actual_amount_kobo,
                                status,
                                skip_or_failure_reason
                            )
                            VALUES ($1, $2, $3, 'beneficiary', NULL, $4, $5, $6, $7, $8, $9, $10, 0, 'skipped_insufficient_funds', $11)
                            `,
                            [
                                executionId,
                                rule.id,
                                rule.name,
                                rule.beneficiary_id,
                                destinationLabel,
                                rule.rule_type,
                                rule.percentage,
                                rule.priority,
                                requestedAmountKobo,
                                reserveErr.details?.availableBalanceKobo ?? 0,
                                'Skipped — Insufficient available salary funds for full requested allocation.',
                            ]
                        );
                        continue;
                    }
                    throw reserveErr;
                } finally {
                    reserveClient.release();
                }

                // Step B — Call Paystack outside DB transaction
                let transferOutcome;
                try {
                    if (!rule.beneficiary_recipient_code) {
                        throw new AppError(
                            400,
                            'BENEFICIARY_RECIPIENT_MISSING',
                            'Beneficiary does not have a valid payment recipient code.'
                        );
                    }

                    transferOutcome = await callPaystackTransferWithSandboxSupport({
                        amountKobo: requestedAmountKobo,
                        recipientCode: rule.beneficiary_recipient_code,
                        reference: transferRef,
                        reason: rule.beneficiary_narration || `PaySplit: ${rule.name}`,
                    });
                } catch (providerErr) {
                    const isUncertainNetworkError =
                        providerErr instanceof AppError &&
                        (providerErr.code === 'PAYMENT_PROVIDER_UNAVAILABLE' ||
                            providerErr.code === 'PAYMENT_PROVIDER_ERROR');

                    if (isUncertainNetworkError) {
                        // Do NOT release funds or auto-retry: mark uncertain so reconciliation checks Paystack first.
                        await pool.query(
                            `
                            UPDATE transfers
                            SET status = 'uncertain', failure_reason = $1, updated_at = NOW()
                            WHERE id = $2
                            `,
                            [providerErr.message, reservedTransferId]
                        );
                        await pool.query(
                            `
                            UPDATE split_execution_items
                            SET skip_or_failure_reason = $1, updated_at = NOW()
                            WHERE id = $2
                            `,
                            [
                                'Transfer outcome uncertain due to provider timeout; awaiting reconciliation.',
                                reservedItemId,
                            ]
                        );
                        continue;
                    }

                    // Provider explicitly rejected transfer before sending funds -> release reserved funds.
                    const failClient = await pool.connect();
                    try {
                        await failClient.query('BEGIN');
                        await failClient.query(
                            `
                            UPDATE transfers
                            SET status = 'failed', failure_reason = $1, updated_at = NOW()
                            WHERE id = $2
                            `,
                            [providerErr.message, reservedTransferId]
                        );
                        await failClient.query(
                            `
                            UPDATE ledger_transactions
                            SET status = 'failed', updated_at = NOW()
                            WHERE id = $1
                            `,
                            [reservedLedgerTx.id]
                        );
                        await failClient.query(
                            `
                            UPDATE split_execution_items
                            SET status = 'failed', actual_amount_kobo = 0, skip_or_failure_reason = $1, updated_at = NOW()
                            WHERE id = $2
                            `,
                            [providerErr.message, reservedItemId]
                        );
                        await failClient.query('COMMIT');
                    } catch (e) {
                        await failClient.query('ROLLBACK');
                        throw e;
                    } finally {
                        failClient.release();
                    }

                    postNotifications.push({
                        type: 'failed_transfer',
                        eventKey: `failed_transfer:${reservedTransferId}`,
                        destinationLabel,
                        amountKobo: requestedAmountKobo,
                        reference: transferRef,
                        reason: providerErr.message,
                    });
                    continue;
                }

                // Step C — Record Paystack transfer response
                const settleClient = await pool.connect();
                try {
                    await settleClient.query('BEGIN');

                    if (transferOutcome.status === 'successful') {
                        await settleClient.query(
                            `
                            UPDATE transfers
                            SET
                                provider = $1,
                                provider_transfer_code = $2,
                                status = 'successful',
                                last_reconciled_at = NOW(),
                                updated_at = NOW()
                            WHERE id = $3
                            `,
                            [
                                transferOutcome.provider,
                                transferOutcome.transferCode,
                                reservedTransferId,
                            ]
                        );
                        await settleClient.query(
                            `
                            UPDATE ledger_transactions
                            SET status = 'completed', provider = $1, updated_at = NOW()
                            WHERE id = $2
                            `,
                            [transferOutcome.provider, reservedLedgerTx.id]
                        );
                        await settleClient.query(
                            `
                            UPDATE split_execution_items
                            SET status = 'successful', actual_amount_kobo = $1, updated_at = NOW()
                            WHERE id = $2
                            `,
                            [requestedAmountKobo, reservedItemId]
                        );

                        postNotifications.push({
                            type: 'disbursement_receipt',
                            eventKey: `disbursement_receipt:${reservedLedgerTx.id}`,
                            destinationLabel,
                            destinationType: 'Beneficiary',
                            amountKobo: requestedAmountKobo,
                            reference: transferRef,
                            maskedAccount: rule.beneficiary_account_number,
                        });
                    } else if (transferOutcome.status === 'failed') {
                        const failReason = 'Transfer was declined by payment provider.';
                        await settleClient.query(
                            `
                            UPDATE transfers
                            SET
                                provider = $1,
                                provider_transfer_code = $2,
                                status = 'failed',
                                failure_reason = $3,
                                last_reconciled_at = NOW(),
                                updated_at = NOW()
                            WHERE id = $4
                            `,
                            [
                                transferOutcome.provider,
                                transferOutcome.transferCode,
                                failReason,
                                reservedTransferId,
                            ]
                        );
                        await settleClient.query(
                            `
                            UPDATE ledger_transactions
                            SET status = 'failed', provider = $1, updated_at = NOW()
                            WHERE id = $2
                            `,
                            [transferOutcome.provider, reservedLedgerTx.id]
                        );
                        await settleClient.query(
                            `
                            UPDATE split_execution_items
                            SET status = 'failed', actual_amount_kobo = 0, skip_or_failure_reason = $1, updated_at = NOW()
                            WHERE id = $2
                            `,
                            [failReason, reservedItemId]
                        );

                        postNotifications.push({
                            type: 'failed_transfer',
                            eventKey: `failed_transfer:${reservedTransferId}`,
                            destinationLabel,
                            amountKobo: requestedAmountKobo,
                            reference: transferRef,
                            reason: failReason,
                        });
                    } else {
                        // processing / pending / uncertain — keep funds reserved until webhook or reconciliation
                        await settleClient.query(
                            `
                            UPDATE transfers
                            SET
                                provider = $1,
                                provider_transfer_code = $2,
                                status = $3,
                                updated_at = NOW()
                            WHERE id = $4
                            `,
                            [
                                transferOutcome.provider,
                                transferOutcome.transferCode,
                                transferOutcome.status,
                                reservedTransferId,
                            ]
                        );
                    }

                    await settleClient.query('COMMIT');
                } catch (e) {
                    await settleClient.query('ROLLBACK');
                    throw e;
                } finally {
                    settleClient.release();
                }
            }
        }
    } finally {
        // Always finalize execution summary so the user is never stranded in 'processing'
        const finalClient = await pool.connect();
        try {
            await finalClient.query('BEGIN');
            const summaryRow = await refreshSplitExecutionSummary(finalClient, executionId);
            await recordAuditLog(finalClient, {
                actorUserId: user.id,
                actorRole: user.role,
                action: 'split_execution.completed',
                targetType: 'split_execution',
                targetId: executionId,
                ipAddress,
                metadata: {
                    triggerType,
                    salaryPaymentId,
                    baseAmountKobo: effectiveBaseAmountKobo,
                    status: summaryRow?.status || 'failed',
                    allocatedWalletsKobo: Number(summaryRow?.allocated_wallets_kobo || 0),
                    allocatedBeneficiariesKobo: Number(summaryRow?.allocated_beneficiaries_kobo || 0),
                    remainingKobo: Number(summaryRow?.remaining_kobo || 0),
                },
            });
            await finalClient.query('COMMIT');
        } catch (err) {
            await finalClient.query('ROLLBACK');
            throw err;
        } finally {
            finalClient.release();
        }
    }

    const detail = await getSplitExecutionDetail(user.id, executionId);

    // Phase 3: Dispatch notifications cleanly after DB commits
    for (const notice of postNotifications) {
        if (notice.type === 'disbursement_receipt') {
            await dispatchNotification({
                userId: user.id,
                eventType: 'disbursement_receipt',
                eventKey: notice.eventKey,
                title: `Disbursement to ${notice.destinationLabel}`,
                message: `Successfully allocated NGN ${(notice.amountKobo / 100).toLocaleString('en-NG', { minimumFractionDigits: 2 })} to ${notice.destinationLabel} (${notice.destinationType}).`,
                mandatory: false,
                sendEmailFn: () =>
                    sendDisbursementReceiptEmail({
                        to: user.email,
                        firstName: user.firstName,
                        destinationLabel: notice.destinationLabel,
                        destinationType: notice.destinationType,
                        amountKobo: notice.amountKobo,
                        reference: notice.reference,
                        maskedAccount: notice.maskedAccount,
                    }),
            });
        } else if (notice.type === 'failed_transfer') {
            await dispatchNotification({
                userId: user.id,
                eventType: 'failed_transfer',
                eventKey: notice.eventKey,
                title: `Transfer failed: ${notice.destinationLabel}`,
                message: `A beneficiary transfer of NGN ${(notice.amountKobo / 100).toLocaleString('en-NG', { minimumFractionDigits: 2 })} to ${notice.destinationLabel} failed: ${notice.reason}`,
                mandatory: false,
                sendEmailFn: () =>
                    sendFailedTransferAlertEmail({
                        to: user.email,
                        firstName: user.firstName,
                        destinationLabel: notice.destinationLabel,
                        amountKobo: notice.amountKobo,
                        reference: notice.reference,
                        reason: notice.reason,
                    }),
            });
        }
    }

    const skippedCount = detail.items.filter(
        (i) => i.status === 'skipped_insufficient_funds'
    ).length;

    await dispatchNotification({
        userId: user.id,
        eventType: 'monthly_split_summary',
        eventKey: `split_summary:${detail.id}`,
        title: `Salary split ${detail.status.replace(/_/g, ' ')}`,
        message: `Processed NGN ${(detail.baseAmountKobo / 100).toLocaleString('en-NG', { minimumFractionDigits: 2 })}: wallets NGN ${(detail.allocatedWalletsKobo / 100).toLocaleString('en-NG', { minimumFractionDigits: 2 })}, beneficiaries NGN ${(detail.allocatedBeneficiariesKobo / 100).toLocaleString('en-NG', { minimumFractionDigits: 2 })}, remaining NGN ${(detail.remainingKobo / 100).toLocaleString('en-NG', { minimumFractionDigits: 2 })}.`,
        mandatory: false,
        sendEmailFn: () =>
            sendMonthlySplitSummaryEmail({
                to: user.email,
                firstName: user.firstName,
                baseAmountKobo: detail.baseAmountKobo,
                allocatedWalletsKobo: detail.allocatedWalletsKobo,
                allocatedBeneficiariesKobo: detail.allocatedBeneficiariesKobo,
                remainingKobo: detail.remainingKobo,
                status: detail.status,
                skippedCount,
            }),
    });

    return {
        created: true,
        execution: detail,
    };
}

/**
 * Ingests a confirmed salary payment (from a Paystack webhook OR an admin test
 * pay-in), posts the double-entry `salary_inflow` ledger transaction idempotently,
 * notifies the user, and automatically executes active split rules if present.
 */
export async function ingestConfirmedSalaryPayment({
    userId,
    amountKobo,
    provider = 'paystack',
    providerReference,
    source = 'provider_webhook',
    initiatedByAdminId = null,
    ipAddress = null,
}) {
    if (!Number.isSafeInteger(amountKobo) || amountKobo <= 0) {
        throw new AppError(400, 'INVALID_AMOUNT', 'Salary amount must be a positive integer in kobo.');
    }
    if (!providerReference || !String(providerReference).trim()) {
        throw new AppError(400, 'PROVIDER_REFERENCE_REQUIRED', 'Provider reference is required.');
    }

    const user = await fetchUserProfile(pool, userId);
    if (!user || !user.isActive) {
        throw new AppError(404, 'USER_NOT_FOUND', 'User account not found or inactive.');
    }
    if (!user.emailVerified || user.kycStatus !== 'approved') {
        throw new AppError(
            403,
            'USER_NOT_ELIGIBLE',
            'User must have verified email and approved KYC to receive salary payments.'
        );
    }

    const client = await pool.connect();
    let paymentRow;
    let salaryAccount;
    let createdPayment = false;

    try {
        await client.query('BEGIN');

        // Idempotent check on (provider, provider_reference)
        const { rows: existingPayRows } = await client.query(
            `
            SELECT *
            FROM salary_payments
            WHERE provider = $1 AND provider_reference = $2
            LIMIT 1
            `,
            [provider, providerReference]
        );

        salaryAccount = await getSalaryCollectionLedgerAccount(client, user.id);
        if (!salaryAccount || salaryAccount.salary_account_status !== 'active') {
            throw new AppError(
                400,
                'SALARY_ACCOUNT_REQUIRED',
                'User does not have an active provisioned salary collection account.'
            );
        }

        if (existingPayRows[0]) {
            paymentRow = existingPayRows[0];
            await client.query('ROLLBACK');
        } else {
            const externalInflowLedgerId = await getSystemLedgerAccountId(
                client,
                'external_inflow',
                salaryAccount.currency || 'NGN'
            );

            const { transaction } = await postLedgerTransaction(client, {
                userId: user.id,
                txType: 'salary_inflow',
                status: 'completed',
                amountKobo,
                currency: salaryAccount.currency || 'NGN',
                description:
                    source === 'admin_test'
                        ? 'Confirmed salary pay-in (sandbox test)'
                        : 'Confirmed salary payment into dedicated collection account',
                idempotencyKey: `salary_inflow:${provider}:${providerReference}`,
                reference: generateLedgerReference('PS-IN'),
                provider,
                providerReference,
                metadata: {
                    source,
                    salaryAccountId: salaryAccount.salary_account_id,
                    initiatedByAdminId,
                },
                entries: [
                    {
                        ledgerAccountId: externalInflowLedgerId,
                        direction: 'debit',
                        amountKobo,
                    },
                    {
                        ledgerAccountId: salaryAccount.ledger_account_id,
                        direction: 'credit',
                        amountKobo,
                    },
                ],
            });

            const { rows: insertedPay } = await client.query(
                `
                INSERT INTO salary_payments (
                    user_id,
                    salary_account_id,
                    ledger_transaction_id,
                    amount_kobo,
                    currency,
                    provider,
                    provider_reference,
                    source,
                    initiated_by_admin_id,
                    status
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'confirmed')
                RETURNING *
                `,
                [
                    user.id,
                    salaryAccount.salary_account_id,
                    transaction.id,
                    amountKobo,
                    salaryAccount.currency || 'NGN',
                    provider,
                    providerReference,
                    source,
                    initiatedByAdminId,
                ]
            );
            paymentRow = insertedPay[0];
            createdPayment = true;

            await recordAuditLog(client, {
                actorUserId: initiatedByAdminId || user.id,
                actorRole: initiatedByAdminId ? 'admin' : 'system',
                action: 'salary_payment.confirmed',
                targetType: 'salary_payment',
                targetId: paymentRow.id,
                ipAddress,
                metadata: {
                    userId: user.id,
                    amountKobo,
                    provider,
                    providerReference,
                    source,
                    ledgerTransactionId: transaction.id,
                },
            });

            await client.query('COMMIT');
        }
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }

    if (createdPayment) {
        await dispatchNotification({
            userId: user.id,
            eventType: 'salary_received',
            eventKey: `salary_received:${paymentRow.id}`,
            title: 'Salary payment received',
            message: `We confirmed NGN ${(Number(paymentRow.amount_kobo) / 100).toLocaleString('en-NG', { minimumFractionDigits: 2 })} into your dedicated salary account (${maskAccountNumber(salaryAccount.account_number)}).`,
            mandatory: false,
            sendEmailFn: () =>
                sendSalaryReceivedEmail({
                    to: user.email,
                    firstName: user.firstName,
                    amountKobo: Number(paymentRow.amount_kobo),
                    reference: paymentRow.provider_reference,
                    accountNumber: salaryAccount.account_number,
                }),
        });
    }

    // Trigger automatic split execution if the user has active split rules
    let splitExecution = null;
    const activeRules = await fetchActiveRulesForExecution(pool, user.id);
    if (activeRules.length > 0) {
        const splitRes = await executeSplit({
            user,
            triggerType: 'automatic',
            salaryPaymentId: paymentRow.id,
            baseAmountKobo: Number(paymentRow.amount_kobo),
            ipAddress,
        });
        splitExecution = splitRes.execution;
    } else {
        // Check if an automatic split already exists from an earlier call
        const { rows: existingSplit } = await pool.query(
            `
            SELECT id FROM split_executions
            WHERE salary_payment_id = $1 AND trigger_type = 'automatic'
            LIMIT 1
            `,
            [paymentRow.id]
        );
        if (existingSplit[0]) {
            splitExecution = await getSplitExecutionDetail(user.id, existingSplit[0].id);
        }
    }

    return {
        created: createdPayment,
        salaryPayment: {
            id: paymentRow.id,
            userId: paymentRow.user_id,
            salaryAccountId: paymentRow.salary_account_id,
            ledgerTransactionId: paymentRow.ledger_transaction_id,
            amountKobo: Number(paymentRow.amount_kobo),
            currency: paymentRow.currency,
            provider: paymentRow.provider,
            providerReference: paymentRow.provider_reference,
            source: paymentRow.source,
            status: paymentRow.status,
            receivedAt: paymentRow.received_at,
        },
        splitExecution,
    };
}

/**
 * Applies a confirmed terminal/intermediate transfer status transition
 * (from either a Paystack webhook or explicit reconciliation) cleanly to
 * `transfers`, `ledger_transactions`, `split_execution_items`, and `split_executions`.
 */
export async function applyTransferStatusUpdate({
    providerReference,
    nextStatus,
    failureReason = null,
    transferCode = null,
}) {
    const client = await pool.connect();
    let notificationPayload = null;
    let updatedTransfer = null;

    try {
        await client.query('BEGIN');

        const { rows } = await client.query(
            `
            SELECT
                t.*,
                lt.status AS ledger_status,
                lt.reference AS ledger_reference,
                sei.split_execution_id,
                sei.destination_label_snapshot,
                b.account_number AS beneficiary_account_number
            FROM transfers t
            INNER JOIN ledger_transactions lt ON lt.id = t.ledger_transaction_id
            LEFT JOIN split_execution_items sei ON sei.id = t.split_execution_item_id
            INNER JOIN beneficiaries b ON b.id = t.beneficiary_id
            WHERE t.provider_reference = $1
            FOR UPDATE OF t
            `,
            [providerReference]
        );

        const transfer = rows[0];
        if (!transfer) {
            await client.query('ROLLBACK');
            return { found: false, transfer: null };
        }

        const prevStatus = transfer.status;

        // Idempotent no-op if already in the target terminal state
        if (prevStatus === nextStatus) {
            await client.query(
                `UPDATE transfers SET last_reconciled_at = NOW(), updated_at = NOW() WHERE id = $1`,
                [transfer.id]
            );
            await client.query('COMMIT');
            return { found: true, changed: false, transfer };
        }

        if (nextStatus === 'successful') {
            if (prevStatus === 'reversed' || prevStatus === 'failed') {
                await client.query('COMMIT');
                return { found: true, changed: false, transfer };
            }

            await client.query(
                `
                UPDATE transfers
                SET
                    status = 'successful',
                    provider_transfer_code = COALESCE($1, provider_transfer_code),
                    failure_reason = NULL,
                    last_reconciled_at = NOW(),
                    updated_at = NOW()
                WHERE id = $2
                `,
                [transferCode, transfer.id]
            );
            await client.query(
                `UPDATE ledger_transactions SET status = 'completed', updated_at = NOW() WHERE id = $1`,
                [transfer.ledger_transaction_id]
            );
            if (transfer.split_execution_item_id) {
                await client.query(
                    `
                    UPDATE split_execution_items
                    SET status = 'successful', actual_amount_kobo = $1, skip_or_failure_reason = NULL, updated_at = NOW()
                    WHERE id = $2
                    `,
                    [Number(transfer.amount_kobo), transfer.split_execution_item_id]
                );
                await refreshSplitExecutionSummary(client, transfer.split_execution_id);
            }

            notificationPayload = {
                type: 'disbursement_receipt',
                userId: transfer.user_id,
                eventKey: `disbursement_receipt:${transfer.ledger_transaction_id}`,
                destinationLabel: transfer.destination_label_snapshot || 'Beneficiary',
                amountKobo: Number(transfer.amount_kobo),
                reference: transfer.ledger_reference,
                maskedAccount: transfer.beneficiary_account_number,
            };
        } else if (nextStatus === 'failed') {
            const reason = failureReason || 'Transfer failed at payment provider.';
            await client.query(
                `
                UPDATE transfers
                SET
                    status = 'failed',
                    provider_transfer_code = COALESCE($1, provider_transfer_code),
                    failure_reason = $2,
                    last_reconciled_at = NOW(),
                    updated_at = NOW()
                WHERE id = $3
                `,
                [transferCode, reason, transfer.id]
            );

            if (transfer.ledger_status === 'completed') {
                await postReversalTransaction(client, {
                    originalTransactionId: transfer.ledger_transaction_id,
                    reason,
                    idempotencyKey: `reversal:transfer:${transfer.id}:failed`,
                    provider: transfer.provider,
                    providerReference: `${transfer.provider_reference}:rev`,
                });
            } else {
                await client.query(
                    `UPDATE ledger_transactions SET status = 'failed', updated_at = NOW() WHERE id = $1`,
                    [transfer.ledger_transaction_id]
                );
            }

            if (transfer.split_execution_item_id) {
                await client.query(
                    `
                    UPDATE split_execution_items
                    SET status = 'failed', actual_amount_kobo = 0, skip_or_failure_reason = $1, updated_at = NOW()
                    WHERE id = $2
                    `,
                    [reason, transfer.split_execution_item_id]
                );
                await refreshSplitExecutionSummary(client, transfer.split_execution_id);
            }

            notificationPayload = {
                type: 'failed_transfer',
                userId: transfer.user_id,
                eventKey: `failed_transfer:${transfer.id}`,
                destinationLabel: transfer.destination_label_snapshot || 'Beneficiary',
                amountKobo: Number(transfer.amount_kobo),
                reference: transfer.ledger_reference,
                reason,
            };
        } else if (nextStatus === 'reversed') {
            const reason = failureReason || 'Transfer was reversed by the payment provider.';
            await client.query(
                `
                UPDATE transfers
                SET
                    status = 'reversed',
                    provider_transfer_code = COALESCE($1, provider_transfer_code),
                    failure_reason = $2,
                    last_reconciled_at = NOW(),
                    updated_at = NOW()
                WHERE id = $3
                `,
                [transferCode, reason, transfer.id]
            );

            if (transfer.ledger_status === 'completed') {
                await postReversalTransaction(client, {
                    originalTransactionId: transfer.ledger_transaction_id,
                    reason,
                    idempotencyKey: `reversal:transfer:${transfer.id}:reversed`,
                    provider: transfer.provider,
                    providerReference: `${transfer.provider_reference}:rev`,
                });
            } else {
                await client.query(
                    `UPDATE ledger_transactions SET status = 'reversed', updated_at = NOW() WHERE id = $1`,
                    [transfer.ledger_transaction_id]
                );
            }

            if (transfer.split_execution_item_id) {
                await client.query(
                    `
                    UPDATE split_execution_items
                    SET status = 'failed', actual_amount_kobo = 0, skip_or_failure_reason = $1, updated_at = NOW()
                    WHERE id = $2
                    `,
                    [reason, transfer.split_execution_item_id]
                );
                await refreshSplitExecutionSummary(client, transfer.split_execution_id);
            }

            notificationPayload = {
                type: 'failed_transfer',
                userId: transfer.user_id,
                eventKey: `reversed_transfer:${transfer.id}`,
                destinationLabel: transfer.destination_label_snapshot || 'Beneficiary',
                amountKobo: Number(transfer.amount_kobo),
                reference: transfer.ledger_reference,
                reason,
            };
        } else {
            // Still pending / processing / uncertain
            await client.query(
                `
                UPDATE transfers
                SET
                    status = $1,
                    provider_transfer_code = COALESCE($2, provider_transfer_code),
                    last_reconciled_at = NOW(),
                    updated_at = NOW()
                WHERE id = $3
                `,
                [nextStatus, transferCode, transfer.id]
            );
        }

        const { rows: freshRows } = await client.query(
            `SELECT * FROM transfers WHERE id = $1`,
            [transfer.id]
        );
        updatedTransfer = freshRows[0];

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }

    if (notificationPayload) {
        const user = await fetchUserProfile(pool, notificationPayload.userId);
        if (user) {
            if (notificationPayload.type === 'disbursement_receipt') {
                await dispatchNotification({
                    userId: user.id,
                    eventType: 'disbursement_receipt',
                    eventKey: notificationPayload.eventKey,
                    title: `Disbursement confirmed: ${notificationPayload.destinationLabel}`,
                    message: `Your transfer of NGN ${(notificationPayload.amountKobo / 100).toLocaleString('en-NG', { minimumFractionDigits: 2 })} to ${notificationPayload.destinationLabel} has been confirmed.`,
                    mandatory: false,
                    sendEmailFn: () =>
                        sendDisbursementReceiptEmail({
                            to: user.email,
                            firstName: user.firstName,
                            destinationLabel: notificationPayload.destinationLabel,
                            destinationType: 'Beneficiary',
                            amountKobo: notificationPayload.amountKobo,
                            reference: notificationPayload.reference,
                            maskedAccount: notificationPayload.maskedAccount,
                        }),
                });
            } else {
                await dispatchNotification({
                    userId: user.id,
                    eventType: 'failed_transfer',
                    eventKey: notificationPayload.eventKey,
                    title: `Transfer update: ${notificationPayload.destinationLabel}`,
                    message: `Your transfer of NGN ${(notificationPayload.amountKobo / 100).toLocaleString('en-NG', { minimumFractionDigits: 2 })} to ${notificationPayload.destinationLabel} could not be completed: ${notificationPayload.reason}`,
                    mandatory: false,
                    sendEmailFn: () =>
                        sendFailedTransferAlertEmail({
                            to: user.email,
                            firstName: user.firstName,
                            destinationLabel: notificationPayload.destinationLabel,
                            amountKobo: notificationPayload.amountKobo,
                            reference: notificationPayload.reference,
                            reason: notificationPayload.reason,
                        }),
                });
            }
        }
    }

    return {
        found: true,
        changed: true,
        transfer: updatedTransfer,
    };
}

/**
 * Reconciles an open (`pending`, `processing`, or `uncertain`) beneficiary transfer
 * with Paystack's `GET /transfer/verify/:reference` before any retry is permitted.
 */
export async function reconcileTransfer({ user, transferId, ipAddress = null }) {
    const { rows } = await pool.query(
        `
        SELECT id, user_id, provider_reference, status, split_execution_item_id
        FROM transfers
        WHERE id = $1 AND user_id = $2
        LIMIT 1
        `,
        [transferId, user.id]
    );

    const transfer = rows[0];
    if (!transfer) {
        throw new AppError(404, 'TRANSFER_NOT_FOUND', 'Transfer record not found.');
    }

    if (['successful', 'failed', 'reversed'].includes(transfer.status)) {
        return {
            reconciled: false,
            transfer: {
                id: transfer.id,
                status: transfer.status,
                providerReference: transfer.provider_reference,
            },
        };
    }

    const verified = await verifyTransfer(transfer.provider_reference);
    const updated = await applyTransferStatusUpdate({
        providerReference: transfer.provider_reference,
        nextStatus: verified.status,
        failureReason: verified.failureReason,
        transferCode: verified.transferCode,
    });

    await recordAuditLog(pool, {
        actorUserId: user.id,
        actorRole: user.role,
        action: 'transfer.reconciled',
        targetType: 'transfer',
        targetId: transfer.id,
        ipAddress,
        metadata: {
            previousStatus: transfer.status,
            reconciledStatus: updated.transfer?.status || verified.status,
            providerReference: transfer.provider_reference,
        },
    });

    return {
        reconciled: true,
        transfer: {
            id: updated.transfer.id,
            status: updated.transfer.status,
            providerReference: updated.transfer.provider_reference,
            providerTransferCode: updated.transfer.provider_transfer_code,
            failureReason: updated.transfer.failure_reason,
            lastReconciledAt: updated.transfer.last_reconciled_at,
        },
    };
}

/**
 * Safely retries a confirmed `failed` beneficiary transfer.
 * Explicitly blocks retrying `pending`, `processing`, `uncertain`, or `successful`
 * transfers so PaySplit never pays a beneficiary twice (PRD FR-18, 9.2).
 */
export async function retryFailedTransfer({ user, transferId, ipAddress = null }) {
    const { rows } = await pool.query(
        `
        SELECT
            t.*,
            b.name AS beneficiary_name,
            b.bank_name AS beneficiary_bank_name,
            b.account_number AS beneficiary_account_number,
            b.narration AS beneficiary_narration,
            b.provider_recipient_code AS beneficiary_recipient_code,
            b.status AS beneficiary_status,
            sei.split_execution_id,
            sei.rule_name_snapshot
        FROM transfers t
        INNER JOIN beneficiaries b ON b.id = t.beneficiary_id
        LEFT JOIN split_execution_items sei ON sei.id = t.split_execution_item_id
        WHERE t.id = $1 AND t.user_id = $2
        LIMIT 1
        `,
        [transferId, user.id]
    );

    const failedTransfer = rows[0];
    if (!failedTransfer) {
        throw new AppError(404, 'TRANSFER_NOT_FOUND', 'Transfer record not found.');
    }

    if (['pending', 'processing', 'uncertain'].includes(failedTransfer.status)) {
        throw new AppError(
            409,
            'TRANSFER_RECONCILIATION_REQUIRED',
            'This transfer has a pending or uncertain outcome and must be reconciled with the payment provider before retrying.'
        );
    }

    if (failedTransfer.status === 'successful') {
        throw new AppError(
            409,
            'TRANSFER_ALREADY_SUCCESSFUL',
            'This transfer has already succeeded and cannot be retried.'
        );
    }

    if (failedTransfer.beneficiary_status !== 'active' || !failedTransfer.beneficiary_recipient_code) {
        throw new AppError(
            400,
            'BENEFICIARY_UNAVAILABLE',
            'The beneficiary is no longer active or lacks a valid payment recipient.'
        );
    }

    const amountKobo = Number(failedTransfer.amount_kobo);
    const nextRetryCount = Number(failedTransfer.retry_count || 0) + 1;
    const retryRef = generateLedgerReference('PS-TR');
    const retryKey = `retry_transfer:${failedTransfer.id}:attempt_${nextRetryCount}`;

    const reserveClient = await pool.connect();
    let newTransferId;
    let newLedgerTx;
    try {
        await reserveClient.query('BEGIN');

        const salaryAccount = await getSalaryCollectionLedgerAccount(reserveClient, user.id);
        if (!salaryAccount || salaryAccount.salary_account_status !== 'active') {
            throw new AppError(
                400,
                'SALARY_ACCOUNT_REQUIRED',
                'An active salary collection account is required to retry this transfer.'
            );
        }

        const externalPayoutLedgerId = await getSystemLedgerAccountId(
            reserveClient,
            'external_payout',
            salaryAccount.currency || 'NGN'
        );

        const { transaction } = await postLedgerTransaction(reserveClient, {
            userId: user.id,
            txType: 'beneficiary_transfer',
            status: 'pending',
            amountKobo,
            currency: salaryAccount.currency || 'NGN',
            description: `Retry #${nextRetryCount} transfer to beneficiary "${failedTransfer.beneficiary_name}"`,
            idempotencyKey: retryKey,
            reference: retryRef,
            relatedTransactionId: failedTransfer.ledger_transaction_id,
            provider: 'paystack',
            providerReference: retryRef,
            metadata: {
                retryOfTransferId: failedTransfer.id,
                retryCount: nextRetryCount,
                beneficiaryId: failedTransfer.beneficiary_id,
            },
            enforceDebitAccountId: salaryAccount.ledger_account_id,
            entries: [
                {
                    ledgerAccountId: salaryAccount.ledger_account_id,
                    direction: 'debit',
                    amountKobo,
                },
                {
                    ledgerAccountId: externalPayoutLedgerId,
                    direction: 'credit',
                    amountKobo,
                },
            ],
        });
        newLedgerTx = transaction;

        const { rows: inserted } = await reserveClient.query(
            `
            INSERT INTO transfers (
                user_id,
                beneficiary_id,
                split_execution_item_id,
                ledger_transaction_id,
                amount_kobo,
                currency,
                idempotency_key,
                provider,
                provider_reference,
                status,
                retry_count
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, 'paystack', $8, 'pending', $9)
            RETURNING id
            `,
            [
                user.id,
                failedTransfer.beneficiary_id,
                failedTransfer.split_execution_item_id,
                newLedgerTx.id,
                amountKobo,
                salaryAccount.currency || 'NGN',
                retryKey,
                retryRef,
                nextRetryCount,
            ]
        );
        newTransferId = inserted[0].id;

        if (failedTransfer.split_execution_item_id) {
            await reserveClient.query(
                `
                UPDATE split_execution_items
                SET status = 'pending', ledger_transaction_id = $1, skip_or_failure_reason = NULL, updated_at = NOW()
                WHERE id = $2
                `,
                [newLedgerTx.id, failedTransfer.split_execution_item_id]
            );
        }

        await reserveClient.query('COMMIT');
    } catch (err) {
        await reserveClient.query('ROLLBACK');
        throw err;
    } finally {
        reserveClient.release();
    }

    // Call Paystack outside DB transaction
    let outcome;
    try {
        outcome = await callPaystackTransferWithSandboxSupport({
            amountKobo,
            recipientCode: failedTransfer.beneficiary_recipient_code,
            reference: retryRef,
            reason:
                failedTransfer.beneficiary_narration ||
                `PaySplit retry: ${failedTransfer.rule_name_snapshot || failedTransfer.beneficiary_name}`,
        });
    } catch (providerErr) {
        const isUncertain =
            providerErr instanceof AppError &&
            (providerErr.code === 'PAYMENT_PROVIDER_UNAVAILABLE' ||
                providerErr.code === 'PAYMENT_PROVIDER_ERROR');

        await applyTransferStatusUpdate({
            providerReference: retryRef,
            nextStatus: isUncertain ? 'uncertain' : 'failed',
            failureReason: providerErr.message,
        });

        throw providerErr;
    }

    const updated = await applyTransferStatusUpdate({
        providerReference: retryRef,
        nextStatus: outcome.status,
        transferCode: outcome.transferCode,
        failureReason: outcome.status === 'failed' ? 'Transfer declined on retry.' : null,
    });

    await recordAuditLog(pool, {
        actorUserId: user.id,
        actorRole: user.role,
        action: 'transfer.retried',
        targetType: 'transfer',
        targetId: newTransferId,
        ipAddress,
        metadata: {
            previousTransferId: failedTransfer.id,
            retryCount: nextRetryCount,
            status: updated.transfer.status,
            reference: retryRef,
        },
    });

    return {
        transfer: {
            id: updated.transfer.id,
            status: updated.transfer.status,
            amountKobo: Number(updated.transfer.amount_kobo),
            retryCount: updated.transfer.retry_count,
            providerReference: updated.transfer.provider_reference,
            providerTransferCode: updated.transfer.provider_transfer_code,
            failureReason: updated.transfer.failure_reason,
        },
    };
}

/**
 * Processes verified Paystack webhook events (`charge.success`, `transfer.success`,
 * `transfer.failed`, `transfer.reversed`).
 */
export async function handlePaystackWebhookEvent(event) {
    const eventName = String(event?.event || '').trim().toLowerCase();
    const data = event?.data || {};

    if (eventName === 'charge.success') {
        const amountKobo = Number(data.amount || 0);
        const reference = data.reference ? String(data.reference) : null;
        const accountNumber =
            data.authorization?.receiver_bank_account_number ||
            data.metadata?.receiver_account_number ||
            null;
        const customerCode = data.customer?.customer_code || null;

        if (!reference || !Number.isSafeInteger(amountKobo) || amountKobo <= 0) {
            return { handled: false, reason: 'Missing amount or reference.' };
        }

        const { rows: saRows } = await pool.query(
            `
            SELECT user_id
            FROM salary_accounts
            WHERE status = 'active'
                AND (
                    ($1::text IS NOT NULL AND account_number = $1)
                    OR ($2::text IS NOT NULL AND provider_customer_code = $2)
                )
            LIMIT 1
            `,
            [accountNumber, customerCode]
        );

        if (!saRows[0]) {
            return { handled: false, reason: 'No matching active salary collection account.' };
        }

        const result = await ingestConfirmedSalaryPayment({
            userId: saRows[0].user_id,
            amountKobo,
            provider: 'paystack',
            providerReference: reference,
            source: 'provider_webhook',
        });

        return {
            handled: true,
            event: eventName,
            salaryPaymentId: result.salaryPayment.id,
            splitExecutionId: result.splitExecution?.id || null,
            duplicate: !result.created,
        };
    }

    if (
        eventName === 'transfer.success' ||
        eventName === 'transfer.failed' ||
        eventName === 'transfer.reversed'
    ) {
        const reference = data.reference ? String(data.reference) : null;
        if (!reference) {
            return { handled: false, reason: 'Missing transfer reference.' };
        }

        const statusMap = {
            'transfer.success': 'successful',
            'transfer.failed': 'failed',
            'transfer.reversed': 'reversed',
        };

        const result = await applyTransferStatusUpdate({
            providerReference: reference,
            nextStatus: statusMap[eventName],
            transferCode: data.transfer_code ? String(data.transfer_code) : null,
            failureReason: data.reason || data.gateway_response || null,
        });

        return {
            handled: result.found,
            event: eventName,
            changed: Boolean(result.changed),
            transferId: result.transfer?.id || null,
        };
    }

    return { handled: false, event: eventName, reason: 'Event type ignored.' };
}
