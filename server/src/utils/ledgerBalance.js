/**
 * Shared authoritative balance queries over the double-entry ledger.
 *
 * For user-owned accounts (`salary_collection` and `wallet`), normal_balance is
 * 'credit': credits increase the balance and debits decrease it.
 *   - postedBalanceKobo  = SUM(credits - debits) for completed transactions
 *   - pendingOutflowKobo = SUM(debits) for pending transactions (reserved funds)
 *   - pendingInflowKobo  = SUM(credits) for pending transactions
 *   - availableBalanceKobo = postedBalanceKobo - pendingOutflowKobo
 */
export async function getLedgerAccountSummary(executor, ledgerAccountId) {
    const { rows } = await executor.query(
        `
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
            )::bigint AS posted_balance_kobo,
            COALESCE(
                SUM(
                    CASE
                        WHEN lt.status = 'pending' AND le.direction = 'debit' THEN le.amount_kobo
                        ELSE 0
                    END
                ),
                0
            )::bigint AS pending_outflow_kobo,
            COALESCE(
                SUM(
                    CASE
                        WHEN lt.status = 'pending' AND le.direction = 'credit' THEN le.amount_kobo
                        ELSE 0
                    END
                ),
                0
            )::bigint AS pending_inflow_kobo,
            COUNT(DISTINCT CASE WHEN lt.status = 'pending' THEN lt.id END)::int AS pending_tx_count
        FROM ledger_entries le
        INNER JOIN ledger_transactions lt ON lt.id = le.transaction_id
        WHERE le.ledger_account_id = $1
        `,
        [ledgerAccountId]
    );

    const row = rows[0] || {};
    const postedBalanceKobo = Number(row.posted_balance_kobo || 0);
    const pendingOutflowKobo = Number(row.pending_outflow_kobo || 0);
    const pendingInflowKobo = Number(row.pending_inflow_kobo || 0);
    const pendingTxCount = Number(row.pending_tx_count || 0);

    return {
        postedBalanceKobo,
        pendingOutflowKobo,
        pendingInflowKobo,
        availableBalanceKobo: postedBalanceKobo - pendingOutflowKobo,
        hasPendingTransactions: pendingTxCount > 0,
    };
}

export async function getWalletLedgerMetrics(executor, ledgerAccountId) {
    const [summary, aggResult] = await Promise.all([
        getLedgerAccountSummary(executor, ledgerAccountId),
        executor.query(
            `
            SELECT
                COALESCE(
                    SUM(
                        CASE
                            WHEN lt.tx_type = 'wallet_allocation'
                                AND lt.status = 'completed'
                                AND le.direction = 'credit'
                            THEN le.amount_kobo
                            ELSE 0
                        END
                    ),
                    0
                )::bigint AS total_allocated_kobo,
                COALESCE(
                    SUM(
                        CASE
                            WHEN lt.tx_type = 'wallet_to_salary'
                                AND lt.status = 'completed'
                                AND le.direction = 'debit'
                            THEN le.amount_kobo
                            ELSE 0
                        END
                    ),
                    0
                )::bigint AS total_moved_to_salary_kobo
            FROM ledger_entries le
            INNER JOIN ledger_transactions lt ON lt.id = le.transaction_id
            WHERE le.ledger_account_id = $1
            `,
            [ledgerAccountId]
        ),
    ]);

    const agg = aggResult.rows[0] || {};
    return {
        ...summary,
        totalAllocatedKobo: Number(agg.total_allocated_kobo || 0),
        totalMovedToSalaryKobo: Number(agg.total_moved_to_salary_kobo || 0),
    };
}
