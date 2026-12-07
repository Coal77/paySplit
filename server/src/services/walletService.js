import crypto from 'node:crypto';
import pool from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import {
    getLedgerAccountSummary,
    getWalletLedgerMetrics,
} from '../utils/ledgerBalance.js';
import {
    generateLedgerReference,
    getSalaryCollectionLedgerAccount,
    postLedgerTransaction,
} from './ledgerService.js';
import { recordAuditLog } from './auditService.js';

function computeTargetProgress(balanceKobo, targetAmountKobo) {
    if (!targetAmountKobo || targetAmountKobo <= 0) {
        return { targetProgressPercent: null, targetReached: false };
    }
    const rawPct = (balanceKobo / targetAmountKobo) * 100;
    const clampedPct = Math.min(100, Math.max(0, Math.round(rawPct * 100) / 100));
    return {
        targetProgressPercent: clampedPct,
        targetReached: balanceKobo >= targetAmountKobo,
    };
}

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

function serializeWalletSummary(row) {
    const targetAmountKobo =
        row.target_amount_kobo !== null && row.target_amount_kobo !== undefined
            ? Number(row.target_amount_kobo)
            : null;
    const postedBalanceKobo = Number(row.posted_balance_kobo || 0);
    const pendingOutflowKobo = Number(row.pending_outflow_kobo || 0);
    const pendingInflowKobo = Number(row.pending_inflow_kobo || 0);
    const availableBalanceKobo = postedBalanceKobo - pendingOutflowKobo;
    const { targetProgressPercent, targetReached } = computeTargetProgress(
        availableBalanceKobo,
        targetAmountKobo
    );
    const splitRule = serializeLinkedRule(row);

    return {
        id: row.id,
        name: row.name,
        category: row.category,
        description: row.description,
        accentColor: row.accent_color,
        status: row.status,
        targetAmountKobo,
        targetProgressPercent,
        targetReached,
        postedBalanceKobo,
        availableBalanceKobo,
        pendingOutflowKobo,
        pendingInflowKobo,
        hasSplitRule: Boolean(splitRule),
        splitRule,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

export async function listWallets(userId) {
    const { rows } = await pool.query(
        `
        SELECT
            w.id,
            w.name,
            w.category,
            w.target_amount_kobo,
            w.description,
            w.accent_color,
            w.status,
            w.created_at,
            w.updated_at,
            COALESCE(bal.posted_balance_kobo, 0)::bigint AS posted_balance_kobo,
            COALESCE(bal.pending_outflow_kobo, 0)::bigint AS pending_outflow_kobo,
            COALESCE(bal.pending_inflow_kobo, 0)::bigint AS pending_inflow_kobo,
            sr.id AS split_rule_id,
            sr.name AS split_rule_name,
            sr.rule_type AS split_rule_type,
            sr.fixed_amount_kobo AS split_rule_fixed_amount_kobo,
            sr.percentage AS split_rule_percentage,
            sr.priority AS split_rule_priority,
            sr.status AS split_rule_status
        FROM wallets w
        LEFT JOIN ledger_accounts la
            ON la.wallet_id = w.id
            AND la.account_type = 'wallet'
        LEFT JOIN LATERAL (
            SELECT
                COALESCE(
                    SUM(
                        CASE
                            WHEN lt.status = 'completed' AND le.direction = 'credit' THEN le.amount_kobo
                            WHEN lt.status = 'completed' AND le.direction = 'debit' THEN -le.amount_kobo
                            ELSE 0
                        END
                    ),
                    0
                ) AS posted_balance_kobo,
                COALESCE(
                    SUM(
                        CASE
                            WHEN lt.status = 'pending' AND le.direction = 'debit' THEN le.amount_kobo
                            ELSE 0
                        END
                    ),
                    0
                ) AS pending_outflow_kobo,
                COALESCE(
                    SUM(
                        CASE
                            WHEN lt.status = 'pending' AND le.direction = 'credit' THEN le.amount_kobo
                            ELSE 0
                        END
                    ),
                    0
                ) AS pending_inflow_kobo
            FROM ledger_entries le
            INNER JOIN ledger_transactions lt ON lt.id = le.transaction_id
            WHERE le.ledger_account_id = la.id
        ) bal ON TRUE
        LEFT JOIN split_rules sr
            ON sr.wallet_id = w.id
            AND sr.status <> 'deleted'
        WHERE w.user_id = $1
            AND w.status = 'active'
        ORDER BY w.created_at DESC
        `,
        [userId]
    );

    return rows.map(serializeWalletSummary);
}

export async function createWallet({
    userId,
    actorRole = 'user',
    name,
    category,
    targetAmountKobo = null,
    description = null,
    accentColor = null,
    ipAddress = null,
}) {
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const { rows } = await client.query(
            `
            INSERT INTO wallets (
                user_id,
                name,
                category,
                target_amount_kobo,
                description,
                accent_color
            )
            VALUES ($1, $2, $3, $4, $5, $6)
            RETURNING
                id,
                name,
                category,
                target_amount_kobo,
                description,
                accent_color,
                status,
                created_at,
                updated_at
            `,
            [userId, name, category, targetAmountKobo ?? null, description ?? null, accentColor ?? null]
        );

        const walletRow = rows[0];

        // Atomically create the wallet's paired double-entry ledger account
        await client.query(
            `
            INSERT INTO ledger_accounts (
                user_id,
                account_type,
                wallet_id,
                currency,
                normal_balance
            )
            VALUES ($1, 'wallet', $2, 'NGN', 'credit')
            `,
            [userId, walletRow.id]
        );

        await recordAuditLog(client, {
            actorUserId: userId,
            actorRole,
            action: 'wallet.created',
            targetType: 'wallet',
            targetId: walletRow.id,
            ipAddress,
            metadata: {
                name: walletRow.name,
                category: walletRow.category,
                targetAmountKobo: walletRow.target_amount_kobo
                    ? Number(walletRow.target_amount_kobo)
                    : null,
            },
        });

        await client.query('COMMIT');

        return serializeWalletSummary({
            ...walletRow,
            posted_balance_kobo: 0,
            pending_outflow_kobo: 0,
            pending_inflow_kobo: 0,
            split_rule_id: null,
        });
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

export async function getWalletDetail(userId, walletId) {
    const { rows } = await pool.query(
        `
        SELECT
            w.id,
            w.name,
            w.category,
            w.target_amount_kobo,
            w.description,
            w.accent_color,
            w.status,
            w.created_at,
            w.updated_at,
            la.id AS ledger_account_id,
            sr.id AS split_rule_id,
            sr.name AS split_rule_name,
            sr.rule_type AS split_rule_type,
            sr.fixed_amount_kobo AS split_rule_fixed_amount_kobo,
            sr.percentage AS split_rule_percentage,
            sr.priority AS split_rule_priority,
            sr.status AS split_rule_status
        FROM wallets w
        LEFT JOIN ledger_accounts la
            ON la.wallet_id = w.id
            AND la.account_type = 'wallet'
        LEFT JOIN split_rules sr
            ON sr.wallet_id = w.id
            AND sr.status <> 'deleted'
        WHERE w.id = $1
            AND w.user_id = $2
            AND w.status = 'active'
        `,
        [walletId, userId]
    );

    const row = rows[0];
    if (!row) {
        throw new AppError(404, 'WALLET_NOT_FOUND', 'Wallet not found.');
    }

    const metrics = row.ledger_account_id
        ? await getWalletLedgerMetrics(pool, row.ledger_account_id)
        : {
              postedBalanceKobo: 0,
              availableBalanceKobo: 0,
              pendingOutflowKobo: 0,
              pendingInflowKobo: 0,
              hasPendingTransactions: false,
              totalAllocatedKobo: 0,
              totalMovedToSalaryKobo: 0,
          };

    let recentActivity = [];
    if (row.ledger_account_id) {
        const { rows: activityRows } = await pool.query(
            `
            SELECT
                lt.id,
                lt.reference,
                lt.tx_type,
                lt.status,
                lt.description,
                lt.currency,
                le.direction,
                le.amount_kobo,
                lt.created_at
            FROM ledger_entries le
            INNER JOIN ledger_transactions lt ON lt.id = le.transaction_id
            WHERE le.ledger_account_id = $1
            ORDER BY lt.created_at DESC
            LIMIT 10
            `,
            [row.ledger_account_id]
        );

        recentActivity = activityRows.map((a) => ({
            transactionId: a.id,
            reference: a.reference,
            txType: a.tx_type,
            status: a.status,
            description: a.description,
            currency: a.currency,
            direction: a.direction,
            amountKobo: Number(a.amount_kobo),
            createdAt: a.created_at,
        }));
    }

    const base = serializeWalletSummary({
        ...row,
        posted_balance_kobo: metrics.postedBalanceKobo,
        pending_outflow_kobo: metrics.pendingOutflowKobo,
        pending_inflow_kobo: metrics.pendingInflowKobo,
    });

    return {
        ...base,
        totalAllocatedKobo: metrics.totalAllocatedKobo,
        totalMovedToSalaryKobo: metrics.totalMovedToSalaryKobo,
        hasPendingTransactions: metrics.hasPendingTransactions,
        recentActivity,
    };
}

export async function updateWallet({
    userId,
    actorRole = 'user',
    walletId,
    updates,
    ipAddress = null,
}) {
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const { rows: existingRows } = await client.query(
            `
            SELECT id, name, category, target_amount_kobo, description, accent_color
            FROM wallets
            WHERE id = $1 AND user_id = $2 AND status = 'active'
            FOR UPDATE
            `,
            [walletId, userId]
        );

        const existing = existingRows[0];
        if (!existing) {
            throw new AppError(404, 'WALLET_NOT_FOUND', 'Wallet not found.');
        }

        const nextName = updates.name ?? existing.name;
        const nextCategory = updates.category ?? existing.category;
        const nextTargetAmountKobo = Object.prototype.hasOwnProperty.call(
            updates,
            'targetAmountKobo'
        )
            ? updates.targetAmountKobo
            : existing.target_amount_kobo;
        const nextDescription = Object.prototype.hasOwnProperty.call(updates, 'description')
            ? updates.description
            : existing.description;
        const nextAccentColor = Object.prototype.hasOwnProperty.call(updates, 'accentColor')
            ? updates.accentColor
            : existing.accent_color;

        await client.query(
            `
            UPDATE wallets
            SET
                name = $1,
                category = $2,
                target_amount_kobo = $3,
                description = $4,
                accent_color = $5,
                updated_at = NOW()
            WHERE id = $6
            `,
            [
                nextName,
                nextCategory,
                nextTargetAmountKobo,
                nextDescription,
                nextAccentColor,
                walletId,
            ]
        );

        await recordAuditLog(client, {
            actorUserId: userId,
            actorRole,
            action: 'wallet.updated',
            targetType: 'wallet',
            targetId: walletId,
            ipAddress,
            metadata: {
                updatedFields: Object.keys(updates),
            },
        });

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }

    return getWalletDetail(userId, walletId);
}

export async function archiveWallet({
    userId,
    actorRole = 'user',
    walletId,
    ipAddress = null,
}) {
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const { rows } = await client.query(
            `
            SELECT w.id, w.name, la.id AS ledger_account_id
            FROM wallets w
            LEFT JOIN ledger_accounts la
                ON la.wallet_id = w.id
                AND la.account_type = 'wallet'
            WHERE w.id = $1
                AND w.user_id = $2
                AND w.status = 'active'
            FOR UPDATE OF w
            `,
            [walletId, userId]
        );

        const wallet = rows[0];
        if (!wallet) {
            throw new AppError(404, 'WALLET_NOT_FOUND', 'Wallet not found.');
        }

        if (wallet.ledger_account_id) {
            const summary = await getLedgerAccountSummary(client, wallet.ledger_account_id);
            if (summary.postedBalanceKobo !== 0 || summary.hasPendingTransactions) {
                throw new AppError(
                    409,
                    'WALLET_NOT_EMPTY',
                    'A wallet with a non-zero balance or pending transactions cannot be removed. Move remaining funds back to your salary account first.',
                    {
                        postedBalanceKobo: summary.postedBalanceKobo,
                        availableBalanceKobo: summary.availableBalanceKobo,
                        hasPendingTransactions: summary.hasPendingTransactions,
                    }
                );
            }
        }

        // Soft-delete any linked active/paused/draft split rule so future splits skip it
        await client.query(
            `
            UPDATE split_rules
            SET status = 'deleted', updated_at = NOW()
            WHERE wallet_id = $1 AND status <> 'deleted'
            `,
            [walletId]
        );

        await client.query(
            `
            UPDATE wallets
            SET status = 'archived', updated_at = NOW()
            WHERE id = $1
            `,
            [walletId]
        );

        await recordAuditLog(client, {
            actorUserId: userId,
            actorRole,
            action: 'wallet.archived',
            targetType: 'wallet',
            targetId: walletId,
            ipAddress,
            metadata: { name: wallet.name },
        });

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

export async function moveWalletToSalary({
    userId,
    actorRole = 'user',
    walletId,
    amountKobo,
    idempotencyKey = null,
    ipAddress = null,
}) {
    const effectiveKey = idempotencyKey
        ? `wallet_to_salary:${userId}:${walletId}:${idempotencyKey}`
        : `wallet_to_salary:${userId}:${walletId}:${crypto.randomUUID()}`;

    const client = await pool.connect();
    let result;
    try {
        await client.query('BEGIN');

        const { rows: walletRows } = await client.query(
            `
            SELECT
                w.id,
                w.name,
                w.status,
                la.id AS ledger_account_id,
                la.currency
            FROM wallets w
            INNER JOIN ledger_accounts la
                ON la.wallet_id = w.id
                AND la.account_type = 'wallet'
            WHERE w.id = $1
                AND w.user_id = $2
                AND w.status = 'active'
            `,
            [walletId, userId]
        );

        const wallet = walletRows[0];
        if (!wallet) {
            throw new AppError(404, 'WALLET_NOT_FOUND', 'Wallet not found.');
        }

        const salaryAccount = await getSalaryCollectionLedgerAccount(client, userId);
        if (!salaryAccount || salaryAccount.salary_account_status !== 'active') {
            throw new AppError(
                400,
                'SALARY_ACCOUNT_REQUIRED',
                'An active dedicated salary collection account is required before moving funds back from a wallet.'
            );
        }

        const { created, transaction } = await postLedgerTransaction(client, {
            userId,
            txType: 'wallet_to_salary',
            status: 'completed',
            amountKobo,
            currency: wallet.currency || 'NGN',
            description: `Moved funds from wallet "${wallet.name}" to salary collection account`,
            idempotencyKey: effectiveKey,
            reference: generateLedgerReference('PS-WS'),
            metadata: {
                walletId: wallet.id,
                walletName: wallet.name,
                salaryAccountId: salaryAccount.salary_account_id,
                feeKobo: 0,
            },
            enforceDebitAccountId: wallet.ledger_account_id,
            entries: [
                {
                    ledgerAccountId: wallet.ledger_account_id,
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

        if (created) {
            await recordAuditLog(client, {
                actorUserId: userId,
                actorRole,
                action: 'wallet.moved_to_salary',
                targetType: 'wallet',
                targetId: wallet.id,
                ipAddress,
                metadata: {
                    amountKobo,
                    transactionId: transaction.id,
                    reference: transaction.reference,
                },
            });
        }

        const [walletBalance, salaryBalance] = await Promise.all([
            getLedgerAccountSummary(client, wallet.ledger_account_id),
            getLedgerAccountSummary(client, salaryAccount.ledger_account_id),
        ]);

        await client.query('COMMIT');

        result = {
            created,
            transaction: {
                id: transaction.id,
                reference: transaction.reference,
                txType: transaction.tx_type,
                status: transaction.status,
                amountKobo: Number(transaction.amount_kobo),
                feeKobo: 0,
                currency: transaction.currency,
                description: transaction.description,
                createdAt: transaction.created_at,
            },
            walletBalanceKobo: walletBalance.availableBalanceKobo,
            salaryAccountBalanceKobo: salaryBalance.availableBalanceKobo,
        };
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }

    return result;
}
