import { useState, useEffect, useCallback } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
    Copy,
    Check,
    Play,
    Plus,
    ArrowRight,
    CalendarClock,
    Landmark,
    Wallet,
    Split,
    ReceiptText,
} from 'lucide-react';
import { apiFetch } from '../../api/client.js';
import { useAuth } from '../../context/AuthContext.jsx';
import {
    formatNaira,
    formatDate,
    formatDateTime,
    formatTxType,
    copyToClipboard,
} from '../../utils/format.js';
import {
    AlertBanner,
    EmptyState,
    LoadingState,
    Modal,
    StatusBadge,
} from '../../components/UI.jsx';

export function DashboardPage() {
    const navigate = useNavigate();
    const { refreshUser } = useAuth();
    const [period, setPeriod] = useState('this_month');
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [copied, setCopied] = useState(false);
    const [provisioning, setProvisioning] = useState(false);
    const [toast, setToast] = useState('');

    // Run Now modal state
    const [runModalOpen, setRunModalOpen] = useState(false);
    const [preview, setPreview] = useState(null);
    const [previewLoading, setPreviewLoading] = useState(false);
    const [runningSplit, setRunningSplit] = useState(false);
    const [runError, setRunError] = useState('');

    const loadDashboard = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            const res = await apiFetch(`/dashboard?period=${period}`);
            setData(res.data);
        } catch (err) {
            setError(err.message || 'Could not load dashboard.');
        } finally {
            setLoading(false);
        }
    }, [period]);

    useEffect(() => {
        loadDashboard();
    }, [loadDashboard]);

    async function handleCopyAccount() {
        if (!data?.salaryAccount?.accountNumber) return;
        await copyToClipboard(data.salaryAccount.accountNumber);
        setCopied(true);
        setTimeout(() => setCopied(false), 1800);
    }

    async function handleProvisionAccount() {
        setProvisioning(true);
        setError('');
        setToast('');
        try {
            const res = await apiFetch('/salary-account/provision', { method: 'POST' });
            setToast(res.message || 'Dedicated salary account provisioned!');
            await Promise.all([refreshUser(), loadDashboard()]);
        } catch (err) {
            setError(err.message || 'Could not provision salary account.');
        } finally {
            setProvisioning(false);
        }
    }

    async function openRunNowModal() {
        setRunModalOpen(true);
        setRunError('');
        setPreview(null);
        setPreviewLoading(true);
        try {
            const res = await apiFetch('/splits/preview');
            setPreview(res.data);
        } catch (err) {
            setRunError(err.message || 'Failed to calculate split preview.');
        } finally {
            setPreviewLoading(false);
        }
    }

    async function confirmRunNow() {
        setRunningSplit(true);
        setRunError('');
        try {
            const idempotencyKey = `web_run_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
            const res = await apiFetch('/splits/run', {
                method: 'POST',
                headers: { 'Idempotency-Key': idempotencyKey },
            });
            setRunModalOpen(false);
            setToast(res.message || 'Manual salary split completed.');
            await loadDashboard();
        } catch (err) {
            setRunError(err.message || 'Split execution failed.');
        } finally {
            setRunningSplit(false);
        }
    }

    if (loading && !data) {
        return <LoadingState label="Loading your PaySplit dashboard..." />;
    }

    const sa = data?.salaryAccount;
    const summary = data?.summary || {};
    const schedule = data?.expectedSchedule || {};
    const prompt = data?.onboarding?.prompt;

    return (
        <div className="stack-md" style={{ gap: 22 }}>
            <div className="row-between">
                <div>
                    <h1 style={{ fontSize: 26 }}>Dashboard</h1>
                    <p className="muted" style={{ fontSize: 14, marginTop: 2 }}>
                        Authoritative overview of your salary collection account, wallets, and
                        allocations.
                    </p>
                </div>

                <div className="row">
                    <select
                        className="select"
                        style={{ width: 'auto' }}
                        value={period}
                        onChange={(e) => setPeriod(e.target.value)}
                        aria-label="Dashboard period"
                    >
                        <option value="this_month">This Month</option>
                        <option value="last_30_days">Last 30 Days</option>
                        <option value="last_90_days">Last 90 Days</option>
                        <option value="all_time">All Time</option>
                    </select>

                    {data?.runNow?.available && (
                        <button type="button" className="btn btn-brand" onClick={openRunNowModal}>
                            <Play size={15} /> Run Split Now
                        </button>
                    )}
                </div>
            </div>

            {toast && <AlertBanner tone="success">{toast}</AlertBanner>}
            {error && <AlertBanner tone="danger">{error}</AlertBanner>}

            {prompt && (
                <AlertBanner
                    tone={prompt.code === 'KYC_PENDING_REVIEW' ? 'info' : 'warning'}
                    title="Complete onboarding to unlock automated salary splits"
                    action={
                        prompt.code === 'COMPLETE_PROFILE' ? (
                            <Link to="/settings" className="btn btn-primary btn-sm">
                                Complete Profile
                            </Link>
                        ) : prompt.code === 'COMPLETE_KYC' ? (
                            <Link to="/kyc" className="btn btn-primary btn-sm">
                                Verify Identity (KYC)
                            </Link>
                        ) : prompt.code === 'PROVISION_SALARY_ACCOUNT' ? (
                            <button
                                type="button"
                                className="btn btn-brand btn-sm"
                                onClick={handleProvisionAccount}
                                disabled={provisioning}
                            >
                                {provisioning ? 'Provisioning...' : 'Provision Salary Account'}
                            </button>
                        ) : null
                    }
                >
                    {prompt.message}
                </AlertBanner>
            )}

            {/* Salary Collection Account Hero */}
            <section className="card-dark">
                <div className="row-between" style={{ alignItems: 'flex-start', gap: 20 }}>
                    <div className="stack-sm">
                        <div className="row" style={{ gap: 8 }}>
                            <Landmark size={18} color="#33a7f5" />
                            <span
                                style={{
                                    fontSize: 12.5,
                                    fontWeight: 600,
                                    textTransform: 'uppercase',
                                    letterSpacing: '0.06em',
                                    color: 'rgba(255,255,255,0.68)',
                                }}
                            >
                                Dedicated Salary Collection Account
                            </span>
                        </div>

                        {sa ? (
                            <>
                                <div
                                    style={{
                                        fontSize: 34,
                                        fontWeight: 800,
                                        fontFamily: 'var(--font-display)',
                                        letterSpacing: '-0.03em',
                                        marginTop: 4,
                                    }}
                                >
                                    {formatNaira(sa.availableBalanceKobo)}
                                </div>
                                <div className="row" style={{ flexWrap: 'wrap', gap: 14, marginTop: 4 }}>
                                    <span style={{ fontSize: 14, color: 'rgba(255,255,255,0.85)' }}>
                                        {sa.bankName}
                                    </span>
                                    <span
                                        className="mono"
                                        style={{
                                            fontSize: 15,
                                            fontWeight: 700,
                                            color: '#7cc9ff',
                                        }}
                                    >
                                        {sa.accountNumber}
                                    </span>
                                    <button
                                        type="button"
                                        className="btn btn-sm"
                                        style={{
                                            background: 'rgba(255,255,255,0.12)',
                                            color: '#fff',
                                        }}
                                        onClick={handleCopyAccount}
                                    >
                                        {copied ? <Check size={14} /> : <Copy size={14} />}
                                        {copied ? 'Copied' : 'Copy account'}
                                    </button>
                                </div>
                                <div
                                    style={{
                                        fontSize: 12.5,
                                        color: 'rgba(255,255,255,0.6)',
                                        marginTop: 4,
                                    }}
                                >
                                    Account Name: {sa.accountName}
                                    {sa.pendingOutflowKobo > 0 &&
                                        ` · Pending Outflow Reserved: ${formatNaira(sa.pendingOutflowKobo)}`}
                                </div>
                            </>
                        ) : (
                            <div style={{ marginTop: 8 }}>
                                <h2 style={{ fontSize: 22, marginBottom: 6 }}>
                                    No salary collection account yet
                                </h2>
                                <p style={{ fontSize: 14, color: 'rgba(255,255,255,0.72)' }}>
                                    Once your KYC is approved, provision a Paystack virtual account
                                    to share with your employer.
                                </p>
                            </div>
                        )}
                    </div>

                    <div
                        style={{
                            background: 'rgba(255,255,255,0.07)',
                            border: '1px solid rgba(255,255,255,0.12)',
                            borderRadius: 14,
                            padding: '14px 18px',
                            minWidth: 240,
                        }}
                    >
                        <div className="row" style={{ gap: 7, marginBottom: 6 }}>
                            <CalendarClock size={16} color="#33a7f5" />
                            <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                                Next Expected Salary & Split
                            </span>
                            <span className="brand-pill">Estimated</span>
                        </div>
                        {schedule.nextExpectedSalaryDate ? (
                            <>
                                <div style={{ fontSize: 18, fontWeight: 700 }}>
                                    {formatDate(schedule.nextExpectedSalaryDate)}
                                </div>
                                <p
                                    style={{
                                        fontSize: 12,
                                        color: 'rgba(255,255,255,0.65)',
                                        marginTop: 4,
                                    }}
                                >
                                    {schedule.salaryAwaited
                                        ? 'Salary is still awaited — splits only run once funds confirm.'
                                        : 'Estimate only. Splits run automatically once confirmed funds arrive.'}
                                </p>
                            </>
                        ) : (
                            <div className="stack-sm">
                                <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.72)' }}>
                                    No expected payday set yet.
                                </p>
                                <Link
                                    to="/settings"
                                    style={{ fontSize: 12.5, color: '#7cc9ff', fontWeight: 600 }}
                                >
                                    Set expected salary day →
                                </Link>
                            </div>
                        )}
                    </div>
                </div>
            </section>

            {/* Authoritative KPIs */}
            <section className="grid-4">
                <div className="stat-card">
                    <span className="stat-label">
                        Salary Received ({data?.period?.label || 'Period'})
                    </span>
                    <span className="stat-value">{formatNaira(summary.salaryReceivedKobo)}</span>
                    <span className="stat-sub">Confirmed external salary inflows only</span>
                </div>
                <div className="stat-card">
                    <span className="stat-label">Total Allocated</span>
                    <span className="stat-value">{formatNaira(summary.totalAllocatedKobo)}</span>
                    <span className="stat-sub">
                        Wallets {formatNaira(summary.allocatedToWalletsKobo)} · Beneficiaries{' '}
                        {formatNaira(summary.allocatedToBeneficiariesKobo)}
                    </span>
                </div>
                <div className="stat-card">
                    <span className="stat-label">Total Wallet Balance</span>
                    <span className="stat-value">{formatNaira(summary.totalWalletBalanceKobo)}</span>
                    <span className="stat-sub">
                        Across {data?.wallets?.length || 0} active savings wallet(s)
                    </span>
                </div>
                <div className="stat-card">
                    <span className="stat-label">Remaining in Salary Account</span>
                    <span className="stat-value">{formatNaira(summary.remainingSalaryKobo)}</span>
                    <span className="stat-sub">Available unallocated balance</span>
                </div>
            </section>

            {/* Wallets & Recent Splits */}
            <section className="grid-2">
                <div className="card">
                    <div className="row-between" style={{ marginBottom: 16 }}>
                        <h3 style={{ fontSize: 17 }}>Your Wallets</h3>
                        <Link to="/wallets" className="btn btn-ghost btn-sm">
                            Manage <ArrowRight size={14} />
                        </Link>
                    </div>

                    {!data?.wallets?.length ? (
                        <EmptyState
                            icon={Wallet}
                            title="No wallets yet"
                            description="Create purpose-based savings wallets (Rent, Emergency, Travel) with optional target amounts."
                            action={
                                <Link to="/wallets" className="btn btn-primary btn-sm">
                                    <Plus size={14} /> Create Wallet
                                </Link>
                            }
                        />
                    ) : (
                        <div className="stack-sm" style={{ gap: 12 }}>
                            {data.wallets.slice(0, 4).map((w) => (
                                <div
                                    key={w.id}
                                    onClick={() => navigate('/wallets')}
                                    style={{
                                        border: '1px solid var(--border-default)',
                                        borderRadius: 12,
                                        padding: 14,
                                        cursor: 'pointer',
                                    }}
                                >
                                    <div className="row-between">
                                        <div>
                                            <strong>{w.name}</strong>
                                            <span
                                                className="muted"
                                                style={{ fontSize: 12, marginLeft: 8 }}
                                            >
                                                {w.category}
                                            </span>
                                        </div>
                                        <strong>{formatNaira(w.availableBalanceKobo)}</strong>
                                    </div>
                                    {w.targetAmountKobo && (
                                        <div style={{ marginTop: 8 }}>
                                            <div className="progress-track">
                                                <div
                                                    className="progress-fill"
                                                    style={{
                                                        width: `${w.targetProgressPercent || 0}%`,
                                                    }}
                                                />
                                            </div>
                                            <div
                                                className="row-between"
                                                style={{ fontSize: 11.5, marginTop: 4 }}
                                            >
                                                <span className="muted">
                                                    {w.targetProgressPercent || 0}% of target
                                                </span>
                                                <span className="muted">
                                                    {formatNaira(w.targetAmountKobo)}
                                                </span>
                                            </div>
                                        </div>
                                    )}
                                </div>
                            ))}
                        </div>
                    )}
                </div>

                <div className="card">
                    <div className="row-between" style={{ marginBottom: 16 }}>
                        <h3 style={{ fontSize: 17 }}>Recent Split Activity</h3>
                        <Link to="/splits" className="btn btn-ghost btn-sm">
                            View all <ArrowRight size={14} />
                        </Link>
                    </div>

                    {!data?.recentSplits?.length ? (
                        <EmptyState
                            icon={Split}
                            title="No salary splits executed yet"
                            description="Configure priority-ordered split rules so your next salary distributes automatically."
                            action={
                                <Link to="/splits" className="btn btn-primary btn-sm">
                                    <Plus size={14} /> Configure Rules
                                </Link>
                            }
                        />
                    ) : (
                        <div className="stack-sm" style={{ gap: 10 }}>
                            {data.recentSplits.map((ex) => (
                                <div
                                    key={ex.id}
                                    onClick={() => navigate('/splits')}
                                    style={{
                                        border: '1px solid var(--border-default)',
                                        borderRadius: 12,
                                        padding: 14,
                                        cursor: 'pointer',
                                    }}
                                >
                                    <div className="row-between">
                                        <strong>{formatNaira(ex.baseAmountKobo)}</strong>
                                        <StatusBadge status={ex.status} />
                                    </div>
                                    <div
                                        className="row-between muted"
                                        style={{ fontSize: 12.5, marginTop: 6 }}
                                    >
                                        <span>
                                            {ex.triggerType === 'automatic' ? 'Auto Split' : 'Run Now'} ·{' '}
                                            Allocated {formatNaira(ex.totalAllocatedKobo)}
                                        </span>
                                        <span>{formatDateTime(ex.createdAt)}</span>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            </section>

            {/* Recent Transactions */}
            <section className="card">
                <div className="row-between" style={{ marginBottom: 14 }}>
                    <h3 style={{ fontSize: 17 }}>Recent Transactions</h3>
                    <Link to="/transactions" className="btn btn-ghost btn-sm">
                        Full history & statements <ArrowRight size={14} />
                    </Link>
                </div>

                {!data?.recentTransactions?.length ? (
                    <EmptyState
                        icon={ReceiptText}
                        title="No transactions yet"
                        description="Salary inflows, wallet allocations, beneficiary transfers, and reversals will appear here."
                    />
                ) : (
                    <div className="table-wrap">
                        <table className="data-table">
                            <thead>
                                <tr>
                                    <th>Date</th>
                                    <th>Type</th>
                                    <th>Destination</th>
                                    <th>Reference</th>
                                    <th>Amount</th>
                                    <th>Status</th>
                                </tr>
                            </thead>
                            <tbody>
                                {data.recentTransactions.map((tx) => (
                                    <tr
                                        key={tx.id}
                                        className="clickable"
                                        onClick={() => navigate('/transactions')}
                                    >
                                        <td>{formatDateTime(tx.createdAt)}</td>
                                        <td>{formatTxType(tx.txType)}</td>
                                        <td>{tx.destination}</td>
                                        <td className="mono" style={{ fontSize: 12 }}>
                                            {tx.reference}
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
                )}
            </section>

            {/* Run Now Preview & Confirm Modal */}
            <Modal
                open={runModalOpen}
                onClose={() => !runningSplit && setRunModalOpen(false)}
                title="Review & Run Split Now"
                subtitle="Preview how your active rules will allocate your current available salary balance."
                large
            >
                {previewLoading ? (
                    <LoadingState label="Calculating allocation preview..." />
                ) : (
                    <div className="stack-md">
                        {runError && <AlertBanner tone="danger">{runError}</AlertBanner>}

                        {preview && (
                            <>
                                <div className="grid-3">
                                    <div className="stat-card">
                                        <span className="stat-label">Available Base</span>
                                        <strong style={{ fontSize: 18 }}>
                                            {formatNaira(preview.baseAmountKobo)}
                                        </strong>
                                    </div>
                                    <div className="stat-card">
                                        <span className="stat-label">Projected Allocation</span>
                                        <strong style={{ fontSize: 18 }}>
                                            {formatNaira(preview.projectedTotalAllocatedKobo)}
                                        </strong>
                                    </div>
                                    <div className="stat-card">
                                        <span className="stat-label">Projected Remainder</span>
                                        <strong style={{ fontSize: 18 }}>
                                            {formatNaira(preview.projectedRemainingKobo)}
                                        </strong>
                                    </div>
                                </div>

                                <div className="table-wrap">
                                    <table className="data-table">
                                        <thead>
                                            <tr>
                                                <th>Priority</th>
                                                <th>Rule</th>
                                                <th>Destination</th>
                                                <th>Requested</th>
                                                <th>Projected Outcome</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {preview.items.map((item) => (
                                                <tr key={item.splitRuleId}>
                                                    <td>#{item.priority}</td>
                                                    <td>
                                                        <strong>{item.ruleName}</strong>
                                                        <div className="muted" style={{ fontSize: 12 }}>
                                                            {item.ruleType === 'percentage'
                                                                ? `${item.percentage}% of base`
                                                                : 'Fixed amount'}
                                                        </div>
                                                    </td>
                                                    <td>
                                                        {item.destinationLabel} ({item.destinationType})
                                                    </td>
                                                    <td>{formatNaira(item.requestedAmountKobo)}</td>
                                                    <td>
                                                        <StatusBadge
                                                            status={
                                                                item.projectedStatus === 'will_execute'
                                                                    ? 'active'
                                                                    : 'skipped_insufficient_funds'
                                                            }
                                                            label={
                                                                item.projectedStatus === 'will_execute'
                                                                    ? 'Will execute'
                                                                    : 'Will skip (insufficient)'
                                                            }
                                                        />
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>

                                <div className="row-between" style={{ marginTop: 6 }}>
                                    <button
                                        type="button"
                                        className="btn btn-secondary"
                                        onClick={() => setRunModalOpen(false)}
                                        disabled={runningSplit}
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        type="button"
                                        className="btn btn-brand"
                                        onClick={confirmRunNow}
                                        disabled={runningSplit || !preview.canRunNow}
                                    >
                                        <Play size={15} />
                                        {runningSplit ? 'Executing split...' : 'Confirm & Execute Split'}
                                    </button>
                                </div>
                            </>
                        )}
                    </div>
                )}
            </Modal>
        </div>
    );
}
