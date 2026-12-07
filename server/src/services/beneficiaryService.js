import pool from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import { maskAccountNumber } from './emailService.js';
import {
    listBanks,
    resolveBankAccount,
    createTransferRecipient,
} from './paystackService.js';
import { recordAuditLog } from './auditService.js';

function serializeLinkedRule(row) {
    if (!row.split_rule_id) {
        return null;
    }
    return {
        id: row.split_rule_id,
        name: row.split_rule_name,
        ruleType: row.split_rule_type,
        fixedAmountKobo:
            row.split_rule_fixed_amount_kobo !== null && row.split_rule_fixed_amount_kobo !== undefined
                ? Number(row.split_rule_fixed_amount_kobo)
                : null,
        percentage:
            row.split_rule_percentage !== null && row.split_rule_percentage !== undefined
                ? Number(row.split_rule_percentage)
                : null,
        priority: row.split_rule_priority,
        status: row.split_rule_status,
    };
}

function serializeBeneficiary(row) {
    const splitRule = serializeLinkedRule(row);
    const cleanAccount = String(row.account_number || '');

    return {
        id: row.id,
        name: row.name,
        category: row.category,
        bankCode: row.bank_code,
        bankName: row.bank_name,
        accountName: row.account_name,
        accountNumberMasked: maskAccountNumber(cleanAccount),
        accountNumberLast4: cleanAccount.slice(-4),
        narration: row.narration,
        provider: row.provider,
        recipientReady: Boolean(row.provider_recipient_code),
        status: row.status,
        hasSplitRule: Boolean(splitRule),
        splitRule,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

async function resolveBankNameFromCode(bankCode, fallbackBankName = null) {
    if (fallbackBankName) {
        return fallbackBankName;
    }
    if (bankCode === '001') {
        return 'Paystack Test Bank';
    }
    try {
        const banks = await listBanks({ country: 'nigeria' });
        const match = banks.find((b) => b.code === bankCode);
        return match?.name || `Bank (${bankCode})`;
    } catch {
        return `Bank (${bankCode})`;
    }
}

export async function getSupportedBanks({ search = '' } = {}) {
    const banks = await listBanks({ country: 'nigeria' });
    const term = String(search || '').trim().toLowerCase();
    if (!term) {
        return banks;
    }
    return banks.filter(
        (bank) =>
            bank.name.toLowerCase().includes(term) ||
            bank.code.toLowerCase().includes(term)
    );
}

export async function lookupBankAccount({ bankCode, accountNumber }) {
    const resolved = await resolveBankAccount({ accountNumber, bankCode });
    const bankName = await resolveBankNameFromCode(bankCode);

    return {
        bankCode,
        bankName,
        accountNumber: resolved.accountNumber,
        accountName: resolved.accountName,
    };
}

async function verifyAndRegisterPaystackRecipient({
    displayName,
    accountNumber,
    bankCode,
    providedAccountName = null,
    providedBankName = null,
    narration = null,
}) {
    let resolvedAccountName = providedAccountName ? String(providedAccountName).trim() : null;

    if (!resolvedAccountName) {
        try {
            const lookup = await resolveBankAccount({ accountNumber, bankCode });
            resolvedAccountName = lookup.accountName;
        } catch (err) {
            // Paystack tightly rate-limits GET /bank/resolve in Test Mode.
            // If rate-limited, let POST /transferrecipient validate the account directly.
            if (!(err instanceof AppError && err.code === 'PAYMENT_PROVIDER_RATE_LIMITED')) {
                throw err;
            }
        }
    }

    const recipient = await createTransferRecipient({
        name: resolvedAccountName || displayName,
        accountNumber,
        bankCode,
        currency: 'NGN',
        description: narration || `PaySplit beneficiary: ${displayName}`,
    });

    const bankName =
        recipient.bankName ||
        (await resolveBankNameFromCode(bankCode, providedBankName));

    return {
        accountName: resolvedAccountName || recipient.name || displayName,
        bankName,
        provider: 'paystack',
        providerRecipientCode: recipient.recipientCode,
    };
}

export async function listBeneficiaries(userId) {
    const { rows } = await pool.query(
        `
        SELECT
            b.id,
            b.name,
            b.account_name,
            b.account_number,
            b.bank_code,
            b.bank_name,
            b.category,
            b.narration,
            b.provider,
            b.provider_recipient_code,
            b.status,
            b.created_at,
            b.updated_at,
            sr.id AS split_rule_id,
            sr.name AS split_rule_name,
            sr.rule_type AS split_rule_type,
            sr.fixed_amount_kobo AS split_rule_fixed_amount_kobo,
            sr.percentage AS split_rule_percentage,
            sr.priority AS split_rule_priority,
            sr.status AS split_rule_status
        FROM beneficiaries b
        LEFT JOIN split_rules sr
            ON sr.beneficiary_id = b.id
            AND sr.status <> 'deleted'
        WHERE b.user_id = $1
            AND b.status = 'active'
        ORDER BY b.created_at DESC
        `,
        [userId]
    );

    return rows.map(serializeBeneficiary);
}

export async function createBeneficiary({
    userId,
    actorRole = 'user',
    name,
    category,
    bankCode,
    bankName = null,
    accountNumber,
    accountName = null,
    narration = null,
    ipAddress = null,
}) {
    // Check duplicate active beneficiary before making external Paystack API calls
    const { rows: dupRows } = await pool.query(
        `
        SELECT id
        FROM beneficiaries
        WHERE user_id = $1
            AND account_number = $2
            AND bank_code = $3
            AND status = 'active'
        `,
        [userId, accountNumber, bankCode]
    );

    if (dupRows.length > 0) {
        throw new AppError(
            409,
            'BENEFICIARY_ALREADY_EXISTS',
            'A beneficiary with this bank and account number already exists.'
        );
    }

    const verified = await verifyAndRegisterPaystackRecipient({
        displayName: name,
        accountNumber,
        bankCode,
        providedAccountName: accountName,
        providedBankName: bankName,
        narration,
    });

    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const { rows } = await client.query(
            `
            INSERT INTO beneficiaries (
                user_id,
                name,
                account_name,
                account_number,
                bank_code,
                bank_name,
                category,
                narration,
                provider,
                provider_recipient_code,
                status
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'active')
            RETURNING
                id,
                name,
                account_name,
                account_number,
                bank_code,
                bank_name,
                category,
                narration,
                provider,
                provider_recipient_code,
                status,
                created_at,
                updated_at
            `,
            [
                userId,
                name,
                verified.accountName,
                accountNumber,
                bankCode,
                verified.bankName,
                category,
                narration ?? null,
                verified.provider,
                verified.providerRecipientCode,
            ]
        );

        const row = rows[0];

        await recordAuditLog(client, {
            actorUserId: userId,
            actorRole,
            action: 'beneficiary.created',
            targetType: 'beneficiary',
            targetId: row.id,
            ipAddress,
            metadata: {
                name: row.name,
                category: row.category,
                bankCode: row.bank_code,
                bankName: row.bank_name,
                accountNumberLast4: row.account_number.slice(-4),
                provider: row.provider,
            },
        });

        await client.query('COMMIT');

        return serializeBeneficiary({ ...row, split_rule_id: null });
    } catch (err) {
        await client.query('ROLLBACK');
        if (err?.code === '23505') {
            throw new AppError(
                409,
                'BENEFICIARY_ALREADY_EXISTS',
                'A beneficiary with this bank and account number already exists.'
            );
        }
        throw err;
    } finally {
        client.release();
    }
}

export async function getBeneficiaryDetail(userId, beneficiaryId) {
    const { rows } = await pool.query(
        `
        SELECT
            b.id,
            b.name,
            b.account_name,
            b.account_number,
            b.bank_code,
            b.bank_name,
            b.category,
            b.narration,
            b.provider,
            b.provider_recipient_code,
            b.status,
            b.created_at,
            b.updated_at,
            sr.id AS split_rule_id,
            sr.name AS split_rule_name,
            sr.rule_type AS split_rule_type,
            sr.fixed_amount_kobo AS split_rule_fixed_amount_kobo,
            sr.percentage AS split_rule_percentage,
            sr.priority AS split_rule_priority,
            sr.status AS split_rule_status
        FROM beneficiaries b
        LEFT JOIN split_rules sr
            ON sr.beneficiary_id = b.id
            AND sr.status <> 'deleted'
        WHERE b.id = $1
            AND b.user_id = $2
            AND b.status = 'active'
        `,
        [beneficiaryId, userId]
    );

    const row = rows[0];
    if (!row) {
        throw new AppError(404, 'BENEFICIARY_NOT_FOUND', 'Beneficiary not found.');
    }

    const { rows: transferRows } = await pool.query(
        `
        SELECT
            t.id,
            t.ledger_transaction_id,
            lt.reference,
            t.amount_kobo,
            t.fee_kobo,
            t.currency,
            t.status,
            t.failure_reason,
            t.created_at,
            t.updated_at
        FROM transfers t
        LEFT JOIN ledger_transactions lt ON lt.id = t.ledger_transaction_id
        WHERE t.beneficiary_id = $1
            AND t.user_id = $2
        ORDER BY t.created_at DESC
        LIMIT 10
        `,
        [beneficiaryId, userId]
    );

    const recentTransfers = transferRows.map((t) => ({
        id: t.id,
        transactionId: t.ledger_transaction_id,
        reference: t.reference,
        amountKobo: Number(t.amount_kobo),
        feeKobo: Number(t.fee_kobo),
        currency: t.currency,
        status: t.status,
        failureReason: t.failure_reason,
        createdAt: t.created_at,
        updatedAt: t.updated_at,
    }));

    return {
        ...serializeBeneficiary(row),
        recentTransfers,
    };
}

export async function updateBeneficiary({
    userId,
    actorRole = 'user',
    beneficiaryId,
    updates,
    ipAddress = null,
}) {
    const { rows: existingRows } = await pool.query(
        `
        SELECT
            id,
            name,
            account_name,
            account_number,
            bank_code,
            bank_name,
            category,
            narration,
            provider,
            provider_recipient_code
        FROM beneficiaries
        WHERE id = $1 AND user_id = $2 AND status = 'active'
        `,
        [beneficiaryId, userId]
    );

    const existing = existingRows[0];
    if (!existing) {
        throw new AppError(404, 'BENEFICIARY_NOT_FOUND', 'Beneficiary not found.');
    }

    const nextName = updates.name ?? existing.name;
    const nextCategory = updates.category ?? existing.category;
    const nextNarration = Object.prototype.hasOwnProperty.call(updates, 'narration')
        ? updates.narration
        : existing.narration;

    const nextBankCode = updates.bankCode ?? existing.bank_code;
    const nextAccountNumber = updates.accountNumber ?? existing.account_number;
    const bankDetailsChanged =
        nextBankCode !== existing.bank_code ||
        nextAccountNumber !== existing.account_number;

    let nextAccountName = existing.account_name;
    let nextBankName = existing.bank_name;
    let nextProvider = existing.provider;
    let nextRecipientCode = existing.provider_recipient_code;

    if (bankDetailsChanged) {
        const { rows: dupRows } = await pool.query(
            `
            SELECT id
            FROM beneficiaries
            WHERE user_id = $1
                AND account_number = $2
                AND bank_code = $3
                AND status = 'active'
                AND id <> $4
            `,
            [userId, nextAccountNumber, nextBankCode, beneficiaryId]
        );

        if (dupRows.length > 0) {
            throw new AppError(
                409,
                'BENEFICIARY_ALREADY_EXISTS',
                'Another active beneficiary with this bank and account number already exists.'
            );
        }

        // Revalidate changed bank/account details with Paystack (PRD FR-12)
        const verified = await verifyAndRegisterPaystackRecipient({
            displayName: nextName,
            accountNumber: nextAccountNumber,
            bankCode: nextBankCode,
            providedAccountName: updates.accountName || null,
            providedBankName: updates.bankName || null,
            narration: nextNarration,
        });

        nextAccountName = verified.accountName;
        nextBankName = verified.bankName;
        nextProvider = verified.provider;
        nextRecipientCode = verified.providerRecipientCode;
    }

    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        await client.query(
            `
            UPDATE beneficiaries
            SET
                name = $1,
                category = $2,
                narration = $3,
                bank_code = $4,
                bank_name = $5,
                account_number = $6,
                account_name = $7,
                provider = $8,
                provider_recipient_code = $9,
                updated_at = NOW()
            WHERE id = $10 AND user_id = $11 AND status = 'active'
            `,
            [
                nextName,
                nextCategory,
                nextNarration,
                nextBankCode,
                nextBankName,
                nextAccountNumber,
                nextAccountName,
                nextProvider,
                nextRecipientCode,
                beneficiaryId,
                userId,
            ]
        );

        await recordAuditLog(client, {
            actorUserId: userId,
            actorRole,
            action: 'beneficiary.updated',
            targetType: 'beneficiary',
            targetId: beneficiaryId,
            ipAddress,
            metadata: {
                updatedFields: Object.keys(updates),
                revalidatedBankDetails: bankDetailsChanged,
            },
        });

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        if (err?.code === '23505') {
            throw new AppError(
                409,
                'BENEFICIARY_ALREADY_EXISTS',
                'Another active beneficiary with this bank and account number already exists.'
            );
        }
        throw err;
    } finally {
        client.release();
    }

    return getBeneficiaryDetail(userId, beneficiaryId);
}

export async function archiveBeneficiary({
    userId,
    actorRole = 'user',
    beneficiaryId,
    ipAddress = null,
}) {
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const { rows } = await client.query(
            `
            SELECT id, name, account_number
            FROM beneficiaries
            WHERE id = $1 AND user_id = $2 AND status = 'active'
            FOR UPDATE
            `,
            [beneficiaryId, userId]
        );

        const beneficiary = rows[0];
        if (!beneficiary) {
            throw new AppError(404, 'BENEFICIARY_NOT_FOUND', 'Beneficiary not found.');
        }

        // Soft-delete any linked non-deleted split rule while keeping historical transfers intact
        await client.query(
            `
            UPDATE split_rules
            SET status = 'deleted', updated_at = NOW()
            WHERE beneficiary_id = $1 AND status <> 'deleted'
            `,
            [beneficiaryId]
        );

        await client.query(
            `
            UPDATE beneficiaries
            SET status = 'archived', updated_at = NOW()
            WHERE id = $1
            `,
            [beneficiaryId]
        );

        await recordAuditLog(client, {
            actorUserId: userId,
            actorRole,
            action: 'beneficiary.archived',
            targetType: 'beneficiary',
            targetId: beneficiaryId,
            ipAddress,
            metadata: {
                name: beneficiary.name,
                accountNumberLast4: beneficiary.account_number.slice(-4),
            },
        });

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}
