import { useState, useEffect, useCallback } from 'react';
import { Download, FileSpreadsheet, FileText, ReceiptText, Search } from 'lucide-react';
import { apiFetch, downloadFile } from '../../api/client.js';
import { formatNaira, formatDateTime, formatTxType } from '../../utils/format.js';
import {
    AlertBanner,
    EmptyState,
    LoadingState,
    Modal,
    StatusBadge,
} from '../../components/UI.jsx';

export function TransactionsPage() {
    const [transactions, setTransactions] = useState([]);
    const [totalCount, setTotalCount] = useState(0);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [downloading, setDownloading] = useState('');

    const [filters, setFilters] = useState({
        search: '',
        txType: '',
        status: '',
        from: '',
        to: '',
    });

    const [detailOpen, setDetailOpen] = useState(false);
    const [detail, setDetail] = useState(null);
    const [detailLoading, setDetailLoading] = useState(false);

    const buildQuery = useCallback(
        (extra = {}) => {
            const params = new URLSearchParams();
            const merged = { ...filters, ...extra };
            for (const [k, v] of Object.entries(merged)) {
                if (v !== undefined && v !== null && String(v).trim() !== '') {
                    params.set(k, String(v).trim());
                }
            }
            return params.toString();
        },
        [filters]
    );

    const loadTransactions = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            const qs = buildQuery({ limit: 50 });
            const res = await apiFetch(`/transactions?${qs}`);
            setTransactions(res.data.transactions || []);
            setTotalCount(res.data.pagination?.totalCount || 0);
        } catch (err) {
            setError(err.message || 'Could not load transactions.');
        } finally {
            setLoading(false);
        }
    }, [buildQuery]);

    useEffect(() => {
        loadTransactions();
    }, [loadTransactions]);

    async function handleDownloadStatement(format) {
        setDownloading(format);
        setError('');
        try {
            const qs = buildQuery({ format });
            await downloadFile(`/transactions/statement?${qs}`, `PaySplit-Statement.${format}`);
        } catch (err) {
            setError(err.message || `Could not download ${format.toUpperCase()} statement.`);
        } finally {
            setDownloading('');
        }
    }

    async function openTransactionDetail(txId) {
        setDetailOpen(true);
        setDetailLoading(true);
        setError('');
        try {
            const res = await apiFetch(`/transactions/${txId}`);
            setDetail(res.data.transaction);
        } catch (err) {
            setError(err.message || 'Could not load transaction details.');
        } finally {
            setDetailLoading(false);
        }
    }

    async function handleDownloadReceiptPdf(tx) {
        setDownloading('receipt');
        setError('');
        try {
            await downloadFile(
                `/transactions/${tx.id}/receipt?format=pdf`,
                `PaySplit-Receipt-${tx.reference}.pdf`
            );
        } catch (err) {
            setError(err.message || 'Could not download receipt PDF.');
        } finally {
            setDownloading('');
        }
    }

    return (
        <div className="stack-md" style={{ gap: 20 }}>
            <div className="row-between">
                <div>
                    <h1 style={{ fontSize: 26 }}>Transactions & Statements</h1>
                    <p className="muted" style={{ fontSize: 14, marginTop: 2 }}>
                        Auditable double-entry history ({totalCount} matching record(s)).
                    </p>
                </div>

                <div className="row">
                    <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={downloading === 'csv'}
                        onClick={() => handleDownloadStatement('csv')}
                    >
                        <FileSpreadsheet size={15} />
                        {downloading === 'csv' ? 'Exporting...' : 'CSV Statement'}
                    </button>
                    <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={downloading === 'pdf'}
                        onClick={() => handleDownloadStatement('pdf')}
                    >
                        <FileText size={15} />
                        {downloading === 'pdf' ? 'Exporting...' : 'PDF Statement'}
                    </button>
                </div>
            </div>

            {error && <AlertBanner tone="danger">{error}</AlertBanner>}

            {/* Filters */}
            <div className="card">
                <div className="grid-4" style={{ gap: 12 }}>
                    <div className="field">
                        <label htmlFor="tx-search">Search</label>
                        <div className="row" style={{ position: 'relative' }}>
                            <Search
                                size={15}
                                style={{
                                    position: 'absolute',
                                    left: 10,
                                    color: 'var(--ink-subtle)',
                                }}
                            />
                            <input
                                id="tx-search"
                                className="input"
                                style={{ paddingLeft: 32 }}
                                placeholder="Reference or description..."
                                value={filters.search}
                                onChange={(e) => setFilters({ ...filters, search: e.target.value })}
                            />
                        </div>
                    </div>

                    <div className="field">
                        <label htmlFor="tx-type">Type</label>
                        <select
                            id="tx-type"
                            className="select"
                            value={filters.txType}
                            onChange={(e) => setFilters({ ...filters, txType: e.target.value })}
                        >
                            <option value="">All types</option>
                            <option value="salary_inflow">Salary Received</option>
                            <option value="wallet_allocation">Wallet Allocation</option>
                            <option value="beneficiary_transfer">Beneficiary Transfer</option>
                            <option value="wallet_to_salary">Wallet → Salary</option>
                            <option value="reversal">Reversal</option>
                        </select>
                    </div>

                    <div className="field">
                        <label htmlFor="tx-status">Status</label>
                        <select
                            id="tx-status"
                            className="select"
                            value={filters.status}
                            onChange={(e) => setFilters({ ...filters, status: e.target.value })}
                        >
                            <option value="">All statuses</option>
                            <option value="completed">Completed</option>
                            <option value="pending">Pending</option>
                            <option value="failed">Failed</option>
                            <option value="reversed">Reversed</option>
                        </select>
                    </div>

                    <div className="form-row" style={{ gap: 8 }}>
                        <div className="field">
                            <label htmlFor="tx-from">From</label>
                            <input
                                id="tx-from"
                                type="date"
                                className="input"
                                value={filters.from}
                                onChange={(e) => setFilters({ ...filters, from: e.target.value })}
                            />
                        </div>
                        <div className="field">
                            <label htmlFor="tx-to">To</label>
                            <input
                                id="tx-to"
                                type="date"
                                className="input"
                                value={filters.to}
                                onChange={(e) => setFilters({ ...filters, to: e.target.value })}
                            />
                        </div>
                    </div>
                </div>
            </div>

            {loading ? (
                <LoadingState label="Loading transactions..." />
            ) : transactions.length === 0 ? (
                <div className="card">
                    <EmptyState
                        icon={ReceiptText}
                        title="No transactions found"
                        description="Adjust your filters or wait for your first salary pay-in and split execution."
                    />
                </div>
            ) : (
                <div className="card">
                    <div className="table-wrap">
                        <table className="data-table">
                            <thead>
                                <tr>
                                    <th>Date</th>
                                    <th>Reference</th>
                                    <th>Type</th>
                                    <th>Source → Destination</th>
                                    <th>Amount</th>
                                    <th>Status</th>
                                </tr>
                            </thead>
                            <tbody>
                                {transactions.map((tx) => (
                                    <tr
                                        key={tx.id}
                                        className="clickable"
                                        onClick={() => openTransactionDetail(tx.id)}
                                    >
                                        <td>{formatDateTime(tx.createdAt)}</td>
                                        <td className="mono" style={{ fontSize: 12 }}>
                                            {tx.reference}
                                        </td>
                                        <td>{formatTxType(tx.txType)}</td>
                                        <td>
                                            <div style={{ fontSize: 13 }}>{tx.destination}</div>
                                            <div className="muted" style={{ fontSize: 11.5 }}>
                                                From: {tx.source}
                                            </div>
                                        </td>
                                        <td>
                                            <strong>{formatNaira(tx.amountKobo)}</strong>
                                        </td>
                                        <td>
                                            <StatusBadge status={tx.status} />
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {/* Transaction Detail & Receipt Modal */}
            <Modal
                open={detailOpen}
                onClose={() => setDetailOpen(false)}
                title="Transaction Details"
                subtitle={detail?.reference || ''}
                large
            >
                {detailLoading || !detail ? (
                    <LoadingState label="Loading transaction..." />
                ) : (
                    <div className="stack-md">
                        <div className="row-between">
                            <div>
                                <div
                                    style={{
                                        fontSize: 28,
                                        fontWeight: 800,
                                        fontFamily: 'var(--font-display)',
                                    }}
                                >
                                    {formatNaira(detail.amountKobo)}
                                </div>
                                <span className="muted" style={{ fontSize: 13 }}>
                                    {formatTxType(detail.txType)} · {formatDateTime(detail.createdAt)}
                                </span>
                            </div>
                            <StatusBadge status={detail.status} />
                        </div>

                        {detail.nextStep && (
                            <AlertBanner
                                tone={detail.transferStatus === 'uncertain' ? 'warning' : 'info'}
                            >
                                {detail.nextStep}
                            </AlertBanner>
                        )}

                        {detail.failureReason && (
                            <AlertBanner tone="danger">
                                <strong>Reason:</strong> {detail.failureReason}
                            </AlertBanner>
                        )}

                        <div
                            style={{
                                background: 'var(--bg-canvas)',
                                border: '1px solid var(--border-default)',
                                borderRadius: 12,
                                padding: 16,
                            }}
                            className="stack-sm"
                        >
                            <div className="row-between">
                                <span className="muted">Source</span>
                                <strong>{detail.source}</strong>
                            </div>
                            <div className="row-between">
                                <span className="muted">Destination</span>
                                <strong>{detail.destination}</strong>
                            </div>
                            {detail.maskedAccountNumber && (
                                <div className="row-between">
                                    <span className="muted">Account</span>
                                    <strong className="mono">{detail.maskedAccountNumber}</strong>
                                </div>
                            )}
                            <div className="row-between">
                                <span className="muted">Fee</span>
                                <strong>{formatNaira(detail.feeKobo || 0)}</strong>
                            </div>
                            {detail.providerReference && (
                                <div className="row-between">
                                    <span className="muted">Provider Reference</span>
                                    <strong className="mono" style={{ fontSize: 12.5 }}>
                                        {detail.providerReference}
                                    </strong>
                                </div>
                            )}
                            <div className="row-between">
                                <span className="muted">Description</span>
                                <span>{detail.description}</span>
                            </div>
                        </div>

                        {detail.ledgerEntries?.length > 0 && (
                            <div>
                                <h4 style={{ fontSize: 14, marginBottom: 8 }}>
                                    Double-Entry Ledger Legs
                                </h4>
                                <div className="table-wrap">
                                    <table className="data-table">
                                        <thead>
                                            <tr>
                                                <th>Account</th>
                                                <th>Direction</th>
                                                <th>Amount</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {detail.ledgerEntries.map((leg) => (
                                                <tr key={leg.id}>
                                                    <td>
                                                        {leg.accountType}
                                                        {leg.walletName ? ` (${leg.walletName})` : ''}
                                                    </td>
                                                    <td style={{ textTransform: 'uppercase' }}>
                                                        {leg.direction}
                                                    </td>
                                                    <td>{formatNaira(leg.amountKobo)}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                        )}

                        <div className="row-between" style={{ paddingTop: 6 }}>
                            <button
                                type="button"
                                className="btn btn-secondary"
                                onClick={() => setDetailOpen(false)}
                            >
                                Close
                            </button>
                            {detail.receiptAvailable && (
                                <button
                                    type="button"
                                    className="btn btn-brand"
                                    disabled={downloading === 'receipt'}
                                    onClick={() => handleDownloadReceiptPdf(detail)}
                                >
                                    <Download size={15} />
                                    {downloading === 'receipt'
                                        ? 'Generating PDF...'
                                        : 'Download PDF Receipt'}
                                </button>
                            )}
                        </div>
                    </div>
                )}
            </Modal>
        </div>
    );
}
