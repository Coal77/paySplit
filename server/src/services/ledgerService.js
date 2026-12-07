import crypto from 'node:crypto';
import { AppError } from '../utils/AppError.js';
import { getLedgerAccountSummary } from '../utils/ledgerBalance.js';

export function generateLedgerReference(prefix = 'PS') {
    const stamp = Date.now().toString(36).toUpperCase();
    const random = crypto.randomBytes(4).toString('hex').toUpperCase();
    return `${prefix}-${stamp}-${random}`;
}

export async function getSystemLedgerAccountId(executor, accountType, currency = 'NGN') {
    const { rows } = await executor.query(
        `
        SELECT id
        FROM ledger_accounts
        WHERE user_id IS NULL
            AND account_type = $1
            AND currency = $2
        LIMIT 1
        `,
        [accountType, currency]
    );

    if (!rows[0]) {
        throw new AppError(
            500,
            'SYSTEM_LEDGER_ACCOUNT_MISSING',
            `System ledger account "${accountType}" (${currency}) is not initialized.`
        );
    }

    return rows[0].id;
}

export async function getSalaryCollectionLedgerAccount(executor, userId) {
    const { rows } = await executor.query(
        `
        SELECT
            la.id AS ledger_account_id,
            la.currency,
            sa.id AS salary_account_id,
            sa.account_number,
            sa.account_name,
            sa.bank_name,
            sa.status AS salary_account_status
        FROM salary_accounts sa
        INNER JOIN ledger_accounts la
            ON la.salary_account_id = sa.id
            AND la.account_type = 'salary_collection'
        WHERE sa.user_id = $1
        LIMIT 1
        `,
        [userId]
    );

    return rows[0] || null;
}

export async function getWalletLedgerAccount(executor, userId, walletId) {
    const { rows } = await executor.query(
        `
        SELECT
            la.id AS ledger_account_id,
            la.currency,
            w.id AS wallet_id,
            w.name AS wallet_name,
            w.category AS wallet_category,
            w.status AS wallet_status
        FROM wallets w
        INNER JOIN ledger_accounts la
            ON la.wallet_id = w.id
            AND la.account_type = 'wallet'
        WHERE w.id = $1
            AND w.user_id = $2
        LIMIT 1
        `,
        [walletId, userId]
    );

    return rows[0] || null;
}

export async function lockLedgerAccount(executor, ledgerAccountId) {
    const { rows } = await executor.query(
        `
        SELECT id
        FROM ledger_accounts
        WHERE id = $1
        FOR UPDATE
        `,
        [ledgerAccountId]
    );

    if (!rows[0]) {
        throw new AppError(404, 'LEDGER_ACCOUNT_NOT_FOUND', 'Ledger account not found.');
    }
}

function validateDoubleEntryInvariant(amountKobo, entries) {
    if (!Number.isSafeInteger(amountKobo) || amountKobo <= 0) {
        throw new AppError(
            400,
            'INVALID_AMOUNT',
            'Transaction amount must be a positive integer in kobo.'
        );
    }

    if (!Array.isArray(entries) || entries.length < 2) {
        throw new Error('Double-entry ledger transaction requires at least two entries.');
    }

    let totalDebits = 0;
    let totalCredits = 0;

    for (const entry of entries) {
        if (!entry?.ledgerAccountId) {
            throw new Error('Every ledger entry must reference a ledgerAccountId.');
        }
        if (!Number.isSafeInteger(entry.amountKobo) || entry.amountKobo <= 0) {
            throw new Error('Every ledger entry amount must be a positive integer in kobo.');
        }
        if (entry.direction === 'debit') {
            totalDebits += entry.amountKobo;
        } else if (entry.direction === 'credit') {
            totalCredits += entry.amountKobo;
        } else {
            throw new Error(`Invalid ledger entry direction: ${entry.direction}`);
        }
    }

    if (totalDebits !== totalCredits || totalDebits !== amountKobo) {
        throw new Error(
            `Double-entry invariant violated: debits=${totalDebits}, credits=${totalCredits}, amount=${amountKobo}`
        );
    }
}

/**
 * Posts an atomic, idempotent double-entry ledger transaction using the provided
 * PostgreSQL transaction client.
 *
 * When `enforceDebitAccountId` is provided, locks that ledger account row with
 * `FOR UPDATE` and guarantees `availableBalanceKobo >= amountKobo` before posting.
 */
export async function postLedgerTransaction(
    client,
    {
        userId,
        txType,
        status = 'completed',
        amountKobo,
        currency = 'NGN',
        description,
        idempotencyKey,
        reference = null,
        relatedTransactionId = null,
        provider = null,
        providerReference = null,
        metadata = {},
        entries,
        enforceDebitAccountId = null,
    }
) {
    validateDoubleEntryInvariant(amountKobo, entries);

    if (!idempotencyKey || !String(idempotencyKey).trim()) {
        throw new Error('Every ledger transaction requires a non-empty idempotencyKey.');
    }

    // Fast idempotency check inside the active transaction
    const { rows: existingRows } = await client.query(
        `
        SELECT
            id,
            reference,
            user_id,
            tx_type,
            status,
            amount_kobo,
            currency,
            description,
            idempotency_key,
            related_transaction_id,
            provider,
            provider_reference,
            metadata,
            created_at,
            updated_at
        FROM ledger_transactions
        WHERE idempotency_key = $1
        LIMIT 1
        `,
        [idempotencyKey]
    );

    if (existingRows[0]) {
        return {
            created: false,
            transaction: existingRows[0],
        };
    }

    if (enforceDebitAccountId) {
        await lockLedgerAccount(client, enforceDebitAccountId);
        const summary = await getLedgerAccountSummary(client, enforceDebitAccountId);
        if (summary.availableBalanceKobo < amountKobo) {
            throw new AppError(
                400,
                'INSUFFICIENT_FUNDS',
                'Insufficient available balance to complete this transaction.',
                {
                    requestedAmountKobo: amountKobo,
                    availableBalanceKobo: summary.availableBalanceKobo,
                }
            );
        }
    }

    const txRef = reference || generateLedgerReference('PS');
    const { rows: txRows } = await client.query(
        `
        INSERT INTO ledger_transactions (
            reference,
            user_id,
            tx_type,
            status,
            amount_kobo,
            currency,
            description,
            idempotency_key,
            related_transaction_id,
            provider,
            provider_reference,
            metadata
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb)
        RETURNING
            id,
            reference,
            user_id,
            tx_type,
            status,
            amount_kobo,
            currency,
            description,
            idempotency_key,
            related_transaction_id,
            provider,
            provider_reference,
            metadata,
            created_at,
            updated_at
        `,
        [
            txRef,
            userId,
            txType,
            status,
            amountKobo,
            currency,
            description,
            idempotencyKey,
            relatedTransactionId,
            provider,
            providerReference,
            JSON.stringify(metadata || {}),
        ]
    );

    const tx = txRows[0];

    for (const entry of entries) {
        await client.query(
            `
            INSERT INTO ledger_entries (
                transaction_id,
                ledger_account_id,
                direction,
                amount_kobo
            )
            VALUES ($1, $2, $3, $4)
            `,
            [tx.id, entry.ledgerAccountId, entry.direction, entry.amountKobo]
        );
    }

    return {
        created: true,
        transaction: tx,
    };
}

/**
 * Posts an offsetting reversal ledger transaction that flips all debit/credit legs
 * of a previously completed transaction while preserving immutable history.
 */
export async function postReversalTransaction(
    client,
    {
        originalTransactionId,
        reason = 'Transfer reversed by payment provider',
        idempotencyKey,
        provider = null,
        providerReference = null,
    }
) {
    const { rows: origRows } = await client.query(
        `
        SELECT id, reference, user_id, amount_kobo, currency, status
        FROM ledger_transactions
        WHERE id = $1
        LIMIT 1
        `,
        [originalTransactionId]
    );

    const original = origRows[0];
    if (!original) {
        throw new AppError(404, 'TRANSACTION_NOT_FOUND', 'Original ledger transaction not found.');
    }

    const { rows: entryRows } = await client.query(
        `
        SELECT ledger_account_id, direction, amount_kobo
        FROM ledger_entries
        WHERE transaction_id = $1
        ORDER BY created_at ASC, id ASC
        `,
        [original.id]
    );

    const flippedEntries = entryRows.map((entry) => ({
        ledgerAccountId: entry.ledger_account_id,
        direction: entry.direction === 'debit' ? 'credit' : 'debit',
        amountKobo: Number(entry.amount_kobo),
    }));

    return postLedgerTransaction(client, {
        userId: original.user_id,
        txType: 'reversal',
        status: 'completed',
        amountKobo: Number(original.amount_kobo),
        currency: original.currency,
        description: `Reversal of ${original.reference}: ${reason}`,
        idempotencyKey,
        reference: generateLedgerReference('PS-RV'),
        relatedTransactionId: original.id,
        provider,
        providerReference,
        metadata: {
            originalReference: original.reference,
            reason,
        },
        entries: flippedEntries,
    });
}

export async function verifyTransactionBalanced(executor, transactionId) {
    const { rows } = await executor.query(
        `
        SELECT
            COALESCE(SUM(CASE WHEN direction = 'debit' THEN amount_kobo ELSE 0 END), 0)::bigint AS total_debits,
            COALESCE(SUM(CASE WHEN direction = 'credit' THEN amount_kobo ELSE 0 END), 0)::bigint AS total_credits,
            COUNT(*)::int AS entry_count
        FROM ledger_entries
        WHERE transaction_id = $1
        `,
        [transactionId]
    );

    const row = rows[0] || {};
    const totalDebits = Number(row.total_debits || 0);
    const totalCredits = Number(row.total_credits || 0);
    return {
        balanced: totalDebits === totalCredits && Number(row.entry_count || 0) >= 2,
        totalDebits,
        totalCredits,
        entryCount: Number(row.entry_count || 0),
    };
}
