import pool from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import { maskAccountNumber } from './emailService.js';
import {
    buildStatementCsv,
    buildStatementPdf,
    buildTransactionReceiptPdf,
} from '../utils/statementFormatter.js';

const VALID_TX_TYPES = new Set([
    'salary_inflow',
    'wallet_allocation',
    'beneficiary_transfer',
    'wallet_to_salary',
    'reversal',
    'fee',
]);

const VALID_STATUSES = new Set(['pending', 'completed', 'failed', 'reversed']);

function parseDateBoundary(dateStr, endOfDay = false) {
    if (!dateStr) return null;
    const raw = String(dateStr).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
        throw new AppError(400, 'INVALID_DATE_FILTER', 'Date filters must use YYYY-MM-DD format.');
    }
    const iso = endOfDay ? `${raw}T23:59:59.999Z` : `${raw}T00:00:00.000Z`;
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) {
        throw new AppError(400, 'INVALID_DATE_FILTER', `Invalid date: ${raw}`);
    }
    return parsed.toISOString();
}

function deriveSourceAndDestination(row) {
    const metadata = row.metadata || {};
    const salaryLabel = row.salary_bank_name
        ? `${row.salary_bank_name} (${maskAccountNumber(row.salary_account_number)})`
        : 'Salary Collection Account';

    const walletLabel = row.wallet_name || metadata.walletName || 'Wallet';
    const beneficiaryLabel =
        row.beneficiary_name ||
        row.item_destination_label ||
        metadata.beneficiaryName ||
        'Beneficiary';

    switch (row.tx_type) {
        case 'salary_inflow':
            return {
                source:
                    row.salary_payment_source === 'admin_test'
                        ? 'Sandbox Employer Pay-In'
                        : 'External Employer Bank Transfer',
                destination: salaryLabel,
                category: 'Salary',
                maskedAccountNumber: row.salary_account_number
                    ? maskAccountNumber(row.salary_account_number)
                    : null,
            };
        case 'wallet_allocation':
            return {
                source: salaryLabel,
                destination: walletLabel,
                category: row.wallet_category || 'Wallet',
                maskedAccountNumber: null,
            };
        case 'wallet_to_salary':
            return {
                source: walletLabel,
                destination: salaryLabel,
                category: row.wallet_category || 'Internal Move',
                maskedAccountNumber: row.salary_account_number
                    ? maskAccountNumber(row.salary_account_number)
                    : null,
            };
        case 'beneficiary_transfer':
            return {
                source: salaryLabel,
                destination: row.beneficiary_bank_name
                    ? `${beneficiaryLabel} (${row.beneficiary_bank_name})`
                    : beneficiaryLabel,
                category: row.beneficiary_category || 'Beneficiary',
                maskedAccountNumber: row.beneficiary_account_number
                    ? maskAccountNumber(row.beneficiary_account_number)
                    : metadata.maskedAccountNumber || null,
            };
        case 'reversal':
            return {
                source: 'External Payout Reversal',
                destination: salaryLabel,
                category: 'Reversal',
                maskedAccountNumber: row.salary_account_number
                    ? maskAccountNumber(row.salary_account_number)
                    : null,
            };
        case 'fee':
        default:
            return {
                source: salaryLabel,
                destination: 'PaySplit Platform Fee',
                category: 'Fee',
                maskedAccountNumber: null,
            };
    }
}

function serializeTransactionRow(row) {
    const { source, destination, category, maskedAccountNumber } = deriveSourceAndDestination(row);
    const feeKobo = Number(row.transfer_fee_kobo ?? row.metadata?.feeKobo ?? 0);

    let nextStep = null;
    if (row.transfer_status === 'uncertain') {
        nextStep =
            'Transfer outcome is uncertain due to a provider timeout. Reconcile the transfer before attempting any retry.';
    } else if (row.transfer_status === 'pending' || row.transfer_status === 'processing') {
        nextStep = 'Transfer is currently processing with the payment provider.';
    } else if (row.status === 'failed' && row.transfer_id) {
        nextStep = 'Transfer failed and reserved funds were released. You may safely retry this transfer.';
    }

    return {
        id: row.id,
        reference: row.reference,
        txType: row.tx_type,
        status: row.status,
        amountKobo: Number(row.amount_kobo),
        feeKobo,
        currency: row.currency,
        description: row.description,
        source,
        destination,
        category,
        maskedAccountNumber,
        provider: row.provider,
        providerReference: row.provider_reference,
        relatedTransactionId: row.related_transaction_id,
        splitExecutionId: row.split_execution_id || null,
        splitRuleId: row.split_rule_id || null,
        splitRuleName: row.rule_name_snapshot || null,
        walletId: row.wallet_id || null,
        beneficiaryId: row.beneficiary_id || null,
        transferId: row.transfer_id || null,
        transferStatus: row.transfer_status || null,
        transferRetryCount: row.transfer_retry_count ?? null,
        failureReason: row.transfer_failure_reason || row.item_skip_or_failure_reason || null,
        nextStep,
        receiptAvailable: row.status === 'completed',
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

const TRANSACTION_BASE_QUERY = `
    SELECT
        lt.id,
        lt.reference,
        lt.user_id,
        lt.tx_type,
        lt.status,
        lt.amount_kobo,
        lt.currency,
        lt.description,
        lt.related_transaction_id,
        lt.provider,
        lt.provider_reference,
        lt.metadata,
        lt.created_at,
        lt.updated_at,
        sp.source AS salary_payment_source,
        sa.account_number AS salary_account_number,
        sa.bank_name AS salary_bank_name,
        sei.split_execution_id,
        sei.split_rule_id,
        sei.rule_name_snapshot,
        sei.destination_label_snapshot AS item_destination_label,
        sei.skip_or_failure_reason AS item_skip_or_failure_reason,
        t.id AS transfer_id,
        t.status AS transfer_status,
        t.fee_kobo AS transfer_fee_kobo,
        t.retry_count AS transfer_retry_count,
        t.failure_reason AS transfer_failure_reason,
        COALESCE(w_entry.id, sei.wallet_id) AS wallet_id,
        w_entry.name AS wallet_name,
        w_entry.category AS wallet_category,
        COALESCE(t.beneficiary_id, sei.beneficiary_id) AS beneficiary_id,
        b.name AS beneficiary_name,
        b.category AS beneficiary_category,
        b.bank_name AS beneficiary_bank_name,
        b.account_number AS beneficiary_account_number
    FROM ledger_transactions lt
    LEFT JOIN salary_payments sp ON sp.ledger_transaction_id = lt.id
    LEFT JOIN salary_accounts sa ON sa.user_id = lt.user_id
    LEFT JOIN LATERAL (
        SELECT
            id,
            split_execution_id,
            split_rule_id,
            rule_name_snapshot,
            destination_label_snapshot,
            skip_or_failure_reason,
            wallet_id,
            beneficiary_id
        FROM split_execution_items
        WHERE ledger_transaction_id = lt.id
        ORDER BY created_at DESC
        LIMIT 1
    ) sei ON TRUE
    LEFT JOIN LATERAL (
        SELECT
            id,
            beneficiary_id,
            status,
            fee_kobo,
            retry_count,
            failure_reason
        FROM transfers
        WHERE ledger_transaction_id = lt.id
        ORDER BY created_at DESC
        LIMIT 1
    ) t ON TRUE
    LEFT JOIN LATERAL (
        SELECT w.id, w.name, w.category
        FROM ledger_entries le
        INNER JOIN ledger_accounts la ON la.id = le.ledger_account_id
        INNER JOIN wallets w ON w.id = la.wallet_id
        WHERE le.transaction_id = lt.id
        LIMIT 1
    ) w_entry ON TRUE
    LEFT JOIN beneficiaries b ON b.id = COALESCE(t.beneficiary_id, sei.beneficiary_id)
`;

function buildTransactionFilters(userId, filters = {}) {
    const clauses = ['lt.user_id = $1'];
    const params = [userId];
    let idx = 2;

    if (filters.txType) {
        const type = String(filters.txType).trim().toLowerCase();
        if (!VALID_TX_TYPES.has(type)) {
            throw new AppError(
                400,
                'INVALID_TX_TYPE_FILTER',
                `Transaction type must be one of: ${[...VALID_TX_TYPES].join(', ')}.`
            );
        }
        clauses.push(`lt.tx_type = $${idx}`);
        params.push(type);
        idx += 1;
    }

    if (filters.status) {
        const status = String(filters.status).trim().toLowerCase();
        if (!VALID_STATUSES.has(status)) {
            throw new AppError(
                400,
                'INVALID_STATUS_FILTER',
                `Status must be one of: ${[...VALID_STATUSES].join(', ')}.`
            );
        }
        clauses.push(`lt.status = $${idx}`);
        params.push(status);
        idx += 1;
    }

    if (filters.walletId) {
        clauses.push(`
            EXISTS (
                SELECT 1
                FROM ledger_entries le_f
                INNER JOIN ledger_accounts la_f ON la_f.id = le_f.ledger_account_id
                WHERE le_f.transaction_id = lt.id
                    AND la_f.wallet_id = $${idx}
            )
        `);
        params.push(filters.walletId);
        idx += 1;
    }

    if (filters.beneficiaryId) {
        clauses.push(`COALESCE(t.beneficiary_id, sei.beneficiary_id) = $${idx}`);
        params.push(filters.beneficiaryId);
        idx += 1;
    }

    const fromIso = parseDateBoundary(filters.from, false);
    if (fromIso) {
        clauses.push(`lt.created_at >= $${idx}::timestamptz`);
        params.push(fromIso);
        idx += 1;
    }

    const toIso = parseDateBoundary(filters.to, true);
    if (toIso) {
        clauses.push(`lt.created_at <= $${idx}::timestamptz`);
        params.push(toIso);
        idx += 1;
    }

    if (filters.search && String(filters.search).trim()) {
        const pattern = `%${String(filters.search).trim()}%`;
        clauses.push(`(
            lt.reference ILIKE $${idx}
            OR lt.description ILIKE $${idx}
            OR COALESCE(lt.provider_reference, '') ILIKE $${idx}
            OR COALESCE(w_entry.name, '') ILIKE $${idx}
            OR COALESCE(b.name, '') ILIKE $${idx}
            OR COALESCE(sei.destination_label_snapshot, '') ILIKE $${idx}
        )`);
        params.push(pattern);
        idx += 1;
    }

    return {
        whereSql: clauses.join(' AND '),
        params,
        nextIndex: idx,
    };
}

export async function listTransactionsForUser(userId, filters = {}) {
    const limit = Math.min(Math.max(Number(filters.limit) || 25, 1), 100);
    const offset = Math.max(Number(filters.offset) || 0, 0);

    const { whereSql, params, nextIndex } = buildTransactionFilters(userId, filters);

    const [{ rows }, { rows: countRows }] = await Promise.all([
        pool.query(
            `
            ${TRANSACTION_BASE_QUERY}
            WHERE ${whereSql}
            ORDER BY lt.created_at DESC, lt.id DESC
            LIMIT $${nextIndex} OFFSET $${nextIndex + 1}
            `,
            [...params, limit, offset]
        ),
        pool.query(
            `
            SELECT COUNT(*)::int AS total_count
            FROM ledger_transactions lt
            LEFT JOIN LATERAL (
                SELECT beneficiary_id, destination_label_snapshot
                FROM split_execution_items
                WHERE ledger_transaction_id = lt.id
                ORDER BY created_at DESC
                LIMIT 1
            ) sei ON TRUE
            LEFT JOIN LATERAL (
                SELECT beneficiary_id
                FROM transfers
                WHERE ledger_transaction_id = lt.id
                ORDER BY created_at DESC
                LIMIT 1
            ) t ON TRUE
            LEFT JOIN LATERAL (
                SELECT w.name
                FROM ledger_entries le
                INNER JOIN ledger_accounts la ON la.id = le.ledger_account_id
                INNER JOIN wallets w ON w.id = la.wallet_id
                WHERE le.transaction_id = lt.id
                LIMIT 1
            ) w_entry ON TRUE
            LEFT JOIN beneficiaries b ON b.id = COALESCE(t.beneficiary_id, sei.beneficiary_id)
            WHERE ${whereSql}
            `,
            params
        ),
    ]);

    return {
        transactions: rows.map(serializeTransactionRow),
        pagination: {
            limit,
            offset,
            totalCount: countRows[0]?.total_count || 0,
            count: rows.length,
        },
    };
}

export async function getTransactionDetailForUser(userId, transactionId) {
    const { rows } = await pool.query(
        `
        ${TRANSACTION_BASE_QUERY}
        WHERE lt.id = $1 AND lt.user_id = $2
        LIMIT 1
        `,
        [transactionId, userId]
    );

    if (!rows[0]) {
        throw new AppError(404, 'TRANSACTION_NOT_FOUND', 'Transaction not found.');
    }

    const { rows: entryRows } = await pool.query(
        `
        SELECT
            le.id,
            le.direction,
            le.amount_kobo,
            la.account_type,
            la.currency,
            w.name AS wallet_name
        FROM ledger_entries le
        INNER JOIN ledger_accounts la ON la.id = le.ledger_account_id
        LEFT JOIN wallets w ON w.id = la.wallet_id
        WHERE le.transaction_id = $1
        ORDER BY le.created_at ASC, le.id ASC
        `,
        [transactionId]
    );

    return {
        ...serializeTransactionRow(rows[0]),
        ledgerEntries: entryRows.map((entry) => ({
            id: entry.id,
            direction: entry.direction,
            amountKobo: Number(entry.amount_kobo),
            accountType: entry.account_type,
            walletName: entry.wallet_name || null,
            currency: entry.currency,
        })),
    };
}

export async function getTransactionReceiptForUser(userId, transactionId, { format = 'json' } = {}) {
    const detail = await getTransactionDetailForUser(userId, transactionId);

    if (!detail.receiptAvailable) {
        throw new AppError(
            400,
            'RECEIPT_UNAVAILABLE',
            `A receipt is only available for completed transactions (current status: ${detail.status}).`
        );
    }

    const receipt = {
        reference: detail.reference,
        txType: detail.txType,
        status: detail.status,
        amountKobo: detail.amountKobo,
        feeKobo: detail.feeKobo,
        currency: detail.currency,
        source: detail.source,
        destination: detail.destination,
        maskedAccountNumber: detail.maskedAccountNumber,
        providerReference: detail.providerReference,
        description: detail.description,
        splitExecutionId: detail.splitExecutionId,
        createdAt: detail.createdAt,
        generatedAt: new Date().toISOString(),
    };

    const normalizedFormat = String(format || 'json').trim().toLowerCase();
    if (normalizedFormat === 'pdf') {
        const buffer = await buildTransactionReceiptPdf(receipt);
        return {
            format: 'pdf',
            filename: `PaySplit-Receipt-${receipt.reference}.pdf`,
            contentType: 'application/pdf',
            buffer,
            receipt,
        };
    }

    if (normalizedFormat !== 'json') {
        throw new AppError(400, 'INVALID_FORMAT', 'Receipt format must be "json" or "pdf".');
    }

    return {
        format: 'json',
        receipt,
    };
}

export async function generateAccountStatementForUser(user, filters = {}) {
    const format = String(filters.format || 'csv').trim().toLowerCase();
    if (format !== 'csv' && format !== 'pdf') {
        throw new AppError(400, 'INVALID_FORMAT', 'Statement format must be "csv" or "pdf".');
    }

    const { whereSql, params } = buildTransactionFilters(user.id, filters);

    const [{ rows }, { rows: saRows }] = await Promise.all([
        pool.query(
            `
            ${TRANSACTION_BASE_QUERY}
            WHERE ${whereSql}
            ORDER BY lt.created_at DESC, lt.id DESC
            LIMIT 1000
            `,
            params
        ),
        pool.query(
            `
            SELECT account_number, bank_name, account_name
            FROM salary_accounts
            WHERE user_id = $1
            LIMIT 1
            `,
            [user.id]
        ),
    ]);

    const transactions = rows.map(serializeTransactionRow);

    // Reconcile statement totals directly from the exported transactions so totals
    // always agree 100% with the statement line items (PRD FR-23).
    const totals = {
        totalSalaryReceivedKobo: 0,
        totalWalletAllocationsKobo: 0,
        totalBeneficiaryTransfersKobo: 0,
        totalWalletToSalaryKobo: 0,
        totalReversalsKobo: 0,
        transactionCount: transactions.length,
    };

    for (const tx of transactions) {
        if (tx.status !== 'completed') continue;
        if (tx.txType === 'salary_inflow') totals.totalSalaryReceivedKobo += tx.amountKobo;
        if (tx.txType === 'wallet_allocation') totals.totalWalletAllocationsKobo += tx.amountKobo;
        if (tx.txType === 'beneficiary_transfer')
            totals.totalBeneficiaryTransfersKobo += tx.amountKobo;
        if (tx.txType === 'wallet_to_salary') totals.totalWalletToSalaryKobo += tx.amountKobo;
        if (tx.txType === 'reversal') totals.totalReversalsKobo += tx.amountKobo;
    }

    const salaryAccount = saRows[0]
        ? {
              accountNumber: saRows[0].account_number,
              bankName: saRows[0].bank_name,
              accountName: saRows[0].account_name,
          }
        : null;

    const period = {
        from: filters.from || null,
        to: filters.to || null,
    };

    const stamp = new Date().toISOString().slice(0, 10);
    if (format === 'csv') {
        const csv = buildStatementCsv({ user, salaryAccount, period, totals, transactions });
        return {
            format: 'csv',
            filename: `PaySplit-Statement-${stamp}.csv`,
            contentType: 'text/csv; charset=utf-8',
            body: csv,
            totals,
        };
    }

    const buffer = await buildStatementPdf({ user, salaryAccount, period, totals, transactions });
    return {
        format: 'pdf',
        filename: `PaySplit-Statement-${stamp}.pdf`,
        contentType: 'application/pdf',
        buffer,
        totals,
    };
}
