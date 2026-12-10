import { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
    Shield,
    Users,
    Send,
    ReceiptText,
    ClipboardList,
    Settings,
    LogOut,
    LayoutDashboard,
    Search,
    CheckCircle2,
    XCircle,
    ArrowLeft,
    Menu,
} from 'lucide-react';
import { apiFetch } from '../../api/client.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { formatNaira, nairaToKobo, formatDateTime } from '../../utils/format.js';
import {
    AlertBanner,
    EmptyState,
    LoadingState,
    Modal,
    StatusBadge,
} from '../../components/UI.jsx';

const TABS = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'users', label: 'Users & KYC', icon: Users },
    { id: 'payins', label: 'Salary Pay-In Test', icon: Send },
    { id: 'salary_txs', label: 'Salary Transactions', icon: ReceiptText },
    { id: 'audit', label: 'Audit Logs', icon: ClipboardList },
    { id: 'settings', label: 'Admin Settings', icon: Settings },
];

export function AdminConsolePage() {
    const navigate = useNavigate();
    const { user, logout, refreshUser } = useAuth();
    const [tab, setTab] = useState('overview');
    const [drawerOpen, setDrawerOpen] = useState(false);
    const [error, setError] = useState('');
    const [toast, setToast] = useState('');

    // Data states
    const [overview, setOverview] = useState(null);
    const [users, setUsers] = useState([]);
    const [userSearch, setUserSearch] = useState('');
    const [eligibleUsers, setEligibleUsers] = useState([]);
    const [salaryTxs, setSalaryTxs] = useState([]);
    const [payInRuns, setPayInRuns] = useState([]);
    const [auditLogs, setAuditLogs] = useState([]);
    const [loading, setLoading] = useState(true);

    // Inspect User modal
    const [inspectOpen, setInspectOpen] = useState(false);
    const [inspectData, setInspectData] = useState(null);
    const [inspectLoading, setInspectLoading] = useState(false);

    // Pay-In form state
    const [selectedPayInUserId, setSelectedPayInUserId] = useState('');
    const [selectedPayInUserDetail, setSelectedPayInUserDetail] = useState(null);
    const [payInAmountNaira, setPayInAmountNaira] = useState('600000');
    const [payInNote, setPayInNote] = useState('');
    const [submittingPayIn, setSubmittingPayIn] = useState(false);
    const [lastPayInResult, setLastPayInResult] = useState(null);

    // Salary Tx detail modal
    const [runDetailOpen, setRunDetailOpen] = useState(false);
    const [runDetail, setRunDetail] = useState(null);
    const [runDetailLoading, setRunDetailLoading] = useState(false);

    // Admin settings
    const [adminProfile, setAdminProfile] = useState({
        firstName: user?.firstName || '',
        lastName: user?.lastName || '',
        phoneNumber: user?.phoneNumber || '',
    });
    const [adminPass, setAdminPass] = useState({
        currentPassword: '',
        newPassword: '',
        confirmPassword: '',
    });

    const loadOverview = useCallback(async () => {
        const res = await apiFetch('/admin/overview');
        setOverview(res.data);
    }, []);

    const loadUsers = useCallback(async () => {
        const qs = userSearch.trim() ? `?search=${encodeURIComponent(userSearch.trim())}` : '';
        const res = await apiFetch(`/admin/users${qs}`);
        setUsers(res.data.users || []);
    }, [userSearch]);

    const loadPayInTab = useCallback(async () => {
        const [elRes, runsRes] = await Promise.all([
            apiFetch('/admin/users?eligibleOnly=true&limit=100'),
            apiFetch('/admin/salary-payins?limit=30'),
        ]);
        const list = elRes.data.users || [];
        setEligibleUsers(list);
        setPayInRuns(runsRes.data.payins || []);
        if (list.length > 0 && !selectedPayInUserId) {
            setSelectedPayInUserId(list[0].id);
        }
    }, [selectedPayInUserId]);

    const loadTabData = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            if (tab === 'overview') {
                await loadOverview();
            } else if (tab === 'users') {
                await loadUsers();
            } else if (tab === 'payins') {
                await loadPayInTab();
            } else if (tab === 'salary_txs') {
                const res = await apiFetch('/admin/salary-transactions?limit=50');
                setSalaryTxs(res.data.salaryTransactions || []);
            } else if (tab === 'audit') {
                const res = await apiFetch('/admin/audit-logs?limit=50');
                setAuditLogs(res.data.logs || []);
            }
        } catch (err) {
            setError(err.message || 'Could not load admin data.');
        } finally {
            setLoading(false);
        }
    }, [tab, loadOverview, loadUsers, loadPayInTab]);

    useEffect(() => {
        loadTabData();
    }, [loadTabData]);

    useEffect(() => {
        if (tab !== 'payins' || !selectedPayInUserId) {
            setSelectedPayInUserDetail(null);
            return;
        }
        apiFetch(`/admin/users/${selectedPayInUserId}`)
            .then((res) => setSelectedPayInUserDetail(res.data))
            .catch(() => setSelectedPayInUserDetail(null));
    }, [tab, selectedPayInUserId]);

    async function openUserInspect(userId) {
        setInspectOpen(true);
        setInspectLoading(true);
        setError('');
        try {
            const res = await apiFetch(`/admin/users/${userId}`);
            setInspectData(res.data);
        } catch (err) {
            setError(err.message || 'Could not load user detail.');
        } finally {
            setInspectLoading(false);
        }
    }

    async function handleKycDecision(targetUserId, decision) {
        let reason;
        if (decision === 'reject') {
            reason = window.prompt('Enter rejection reason for the user:');
            if (!reason || reason.trim().length < 3) return;
        }
        setError('');
        setToast('');
        try {
            const res = await apiFetch(`/admin/users/${targetUserId}/kyc`, {
                method: 'PATCH',
                body: { decision, ...(reason ? { reason: reason.trim() } : {}) },
            });
            setToast(res.message || 'KYC decision recorded.');
            await Promise.all([loadUsers(), openUserInspect(targetUserId)]);
        } catch (err) {
            setError(err.message || 'Could not update user KYC.');
        }
    }

    async function handleInitiatePayIn(e) {
        e.preventDefault();
        setError('');
        setToast('');
        const amountKobo = nairaToKobo(payInAmountNaira);
        if (!selectedPayInUserId || !amountKobo) {
            setError('Select an eligible user and enter a valid salary amount in Naira.');
            return;
        }
        setSubmittingPayIn(true);
        try {
            const res = await apiFetch('/admin/salary-payins', {
                method: 'POST',
                headers: { 'Idempotency-Key': `admin_ui_${Date.now()}` },
                body: {
                    userId: selectedPayInUserId,
                    amountKobo,
                    note: payInNote.trim() || undefined,
                },
            });
            setLastPayInResult(res.data);
            setToast('Sandbox salary pay-in confirmed and split engine executed!');
            setPayInNote('');
            await loadPayInTab();
        } catch (err) {
            setError(err.message || 'Could not initiate salary pay-in.');
        } finally {
            setSubmittingPayIn(false);
        }
    }

    async function openRunDetail(salaryPaymentId) {
        setRunDetailOpen(true);
        setRunDetailLoading(true);
        setError('');
        try {
            const res = await apiFetch(`/admin/salary-transactions/${salaryPaymentId}`);
            setRunDetail(res.data);
        } catch (err) {
            setError(err.message || 'Could not load run details.');
        } finally {
            setRunDetailLoading(false);
        }
    }

    async function handleAdminProfileSave(e) {
        e.preventDefault();
        setError('');
        setToast('');
        try {
            await apiFetch('/admin/profile', { method: 'PATCH', body: adminProfile });
            await refreshUser();
            setToast('Admin profile updated.');
        } catch (err) {
            setError(err.message || 'Could not update profile.');
        }
    }

    async function handleAdminPasswordChange(e) {
        e.preventDefault();
        setError('');
        setToast('');
        if (adminPass.newPassword !== adminPass.confirmPassword) {
            setError('New passwords do not match.');
            return;
        }
        try {
            await apiFetch('/admin/change-password', { method: 'POST', body: adminPass });
            setAdminPass({ currentPassword: '', newPassword: '', confirmPassword: '' });
            setToast('Admin password updated.');
        } catch (err) {
            setError(err.message || 'Could not change password.');
        }
    }

    return (
        <div className="app-shell">
            <div
                className={`sidebar-overlay ${drawerOpen ? 'open' : ''}`}
                onClick={() => setDrawerOpen(false)}
            />
            <aside className={`sidebar ${drawerOpen ? 'open' : ''}`}>
                <div className="sidebar-brand">
                    <span className="brand-mark">
                        <Shield size={18} />
                    </span>
                    <div>
                        <div className="brand-name">PaySplit</div>
                        <span className="brand-pill">Admin Console</span>
                    </div>
                </div>

                <nav className="sidebar-nav">
                    {TABS.map(({ id, label, icon: Icon }) => (
                        <button
                            key={id}
                            type="button"
                            className={`nav-link ${tab === id ? 'active' : ''}`}
                            onClick={() => {
                                setTab(id);
                                setDrawerOpen(false);
                                setToast('');
                                setError('');
                            }}
                        >
                            <Icon size={18} />
                            <span>{label}</span>
                        </button>
                    ))}
                </nav>

                <div className="sidebar-footer">
                    <button
                        type="button"
                        className="nav-link"
                        onClick={() => navigate('/dashboard')}
                    >
                        <ArrowLeft size={18} />
                        <span>Customer App</span>
                    </button>
                    <button
                        type="button"
                        className="nav-link"
                        onClick={() => {
                            logout();
                            navigate('/login', { replace: true });
                        }}
                    >
                        <LogOut size={18} />
                        <span>Sign out</span>
                    </button>
                </div>
            </aside>

            <div className="app-main">
                <header className="topbar">
                    <div className="row topbar-user">
                        <button
                            type="button"
                            className="btn btn-secondary btn-sm mobile-menu-btn"
                            onClick={() => setDrawerOpen(true)}
                            aria-label="Open admin menu"
                            style={{ flexShrink: 0 }}
                        >
                            <Menu size={18} />
                        </button>
                        <div className="topbar-user">
                            <strong className="topbar-user-name" style={{ fontSize: 15 }}>
                                Administrator Workspace
                            </strong>
                            <span className="muted topbar-user-email" style={{ fontSize: 12.5 }}>
                                {user?.firstName} {user?.lastName} · {user?.email}
                            </span>
                        </div>
                    </div>
                    <div className="topbar-actions">
                        {overview?.environment && (
                            <span
                                className={`badge ${
                                    overview.environment.paymentMode === 'live'
                                        ? 'badge-danger'
                                        : 'badge-warning'
                                }`}
                            >
                                {overview.environment.paymentMode === 'live'
                                    ? 'Live Payment Mode'
                                    : 'Sandbox Mode'}
                            </span>
                        )}
                        <span className="badge badge-info">Admin RBAC Active</span>
                    </div>
                </header>

                <main className="page-content">
                    {toast && <AlertBanner tone="success">{toast}</AlertBanner>}
                    {error && <AlertBanner tone="danger">{error}</AlertBanner>}

                    {loading && tab !== 'settings' ? (
                        <LoadingState label="Loading admin workspace..." />
                    ) : tab === 'overview' && overview ? (
                        <div className="stack-md" style={{ gap: 20 }}>
                            <h1 style={{ fontSize: 26 }}>Platform Overview</h1>

                            <div className="grid-4">
                                <div className="stat-card">
                                    <span className="stat-label">Registered Users</span>
                                    <span className="stat-value">
                                        {overview.metrics.totalRegisteredUsers}
                                    </span>
                                    <span className="stat-sub">
                                        {overview.metrics.verifiedUsersCount} verified ·{' '}
                                        {overview.metrics.unverifiedUsersCount} unverified
                                    </span>
                                </div>
                                <div className="stat-card">
                                    <span className="stat-label">Eligible for Pay-In</span>
                                    <span className="stat-value">
                                        {overview.metrics.eligibleForPayInCount}
                                    </span>
                                    <span className="stat-sub">
                                        Verified KYC + active salary account
                                    </span>
                                </div>
                                <div className="stat-card">
                                    <span className="stat-label">Pending KYC Reviews</span>
                                    <span className="stat-value">
                                        {overview.metrics.pendingReviewKycCount}
                                    </span>
                                    <span className="stat-sub">Awaiting admin review</span>
                                </div>
                                <div className="stat-card">
                                    <span className="stat-label">Total Confirmed Salary Paid</span>
                                    <span className="stat-value">
                                        {formatNaira(overview.metrics.totalConfirmedSalaryPaidKobo, {
                                            compact: true,
                                        })}
                                    </span>
                                    <span className="stat-sub">
                                        Live {formatNaira(overview.metrics.liveSalaryPaidKobo)} ·
                                        Sandbox Test{' '}
                                        {formatNaira(overview.metrics.adminTestSalaryPaidKobo)}
                                    </span>
                                </div>
                            </div>

                            <div className="card">
                                <div className="row-between" style={{ marginBottom: 14 }}>
                                    <h3 style={{ fontSize: 17 }}>Recent Admin Pay-In Test Runs</h3>
                                    <button
                                        type="button"
                                        className="btn btn-brand btn-sm"
                                        onClick={() => setTab('payins')}
                                    >
                                        <Send size={14} /> Run New Salary Pay-In
                                    </button>
                                </div>
                                {!overview.recentAdminRuns?.length ? (
                                    <EmptyState
                                        icon={Send}
                                        title="No admin test runs yet"
                                        description="Use the Salary Pay-In Test console to simulate an incoming salary and inspect the resulting split."
                                    />
                                ) : (
                                    <div className="table-wrap">
                                        <table className="data-table">
                                            <thead>
                                                <tr>
                                                    <th>Date</th>
                                                    <th>User</th>
                                                    <th>Amount</th>
                                                    <th>Split Status</th>
                                                    <th>Admin</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {overview.recentAdminRuns.map((run) => (
                                                    <tr
                                                        key={run.id}
                                                        className="clickable"
                                                        onClick={() => openRunDetail(run.id)}
                                                    >
                                                        <td>{formatDateTime(run.receivedAt)}</td>
                                                        <td>
                                                            <strong>{run.userName}</strong>
                                                            <div
                                                                className="muted"
                                                                style={{ fontSize: 12 }}
                                                            >
                                                                {run.userEmail}
                                                            </div>
                                                        </td>
                                                        <td>{formatNaira(run.amountKobo)}</td>
                                                        <td>
                                                            <StatusBadge
                                                                status={run.splitStatus || 'confirmed'}
                                                                label={
                                                                    run.splitStatus ||
                                                                    'No active rules'
                                                                }
                                                            />
                                                        </td>
                                                        <td>{run.initiatedByAdmin || '—'}</td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                )}
                            </div>
                        </div>
                    ) : tab === 'users' ? (
                        <div className="stack-md" style={{ gap: 18 }}>
                            <div className="row-between">
                                <h1 style={{ fontSize: 26 }}>Registered Users & KYC</h1>
                                <div className="row">
                                    <input
                                        className="input"
                                        placeholder="Search name, email, or account..."
                                        value={userSearch}
                                        onChange={(e) => setUserSearch(e.target.value)}
                                        style={{ width: 260 }}
                                    />
                                    <button
                                        type="button"
                                        className="btn btn-secondary btn-sm"
                                        onClick={loadUsers}
                                    >
                                        <Search size={14} /> Search
                                    </button>
                                </div>
                            </div>

                            <div className="card">
                                <div className="table-wrap">
                                    <table className="data-table">
                                        <thead>
                                            <tr>
                                                <th>User</th>
                                                <th>KYC Status</th>
                                                <th>Salary Account</th>
                                                <th>Pay-In Eligibility</th>
                                                <th>Action</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {users.map((u) => (
                                                <tr key={u.id}>
                                                    <td>
                                                        <strong>
                                                            {u.firstName} {u.lastName}
                                                        </strong>
                                                        <div className="muted" style={{ fontSize: 12 }}>
                                                            {u.email}
                                                        </div>
                                                    </td>
                                                    <td>
                                                        <StatusBadge status={u.kycStatus} />
                                                    </td>
                                                    <td>
                                                        {u.salaryAccount ? (
                                                            <span className="mono" style={{ fontSize: 12.5 }}>
                                                                {u.salaryAccount.accountNumber}
                                                            </span>
                                                        ) : (
                                                            <span className="muted">Not provisioned</span>
                                                        )}
                                                    </td>
                                                    <td>
                                                        {u.isEligibleForPayIn ? (
                                                            <StatusBadge
                                                                status="approved"
                                                                label="Eligible"
                                                            />
                                                        ) : (
                                                            <div>
                                                                <StatusBadge
                                                                    status="not_started"
                                                                    label="Not eligible"
                                                                />
                                                                <div
                                                                    className="muted"
                                                                    style={{
                                                                        fontSize: 11.5,
                                                                        marginTop: 3,
                                                                    }}
                                                                >
                                                                    {u.ineligibilityReason}
                                                                </div>
                                                            </div>
                                                        )}
                                                    </td>
                                                    <td>
                                                        <button
                                                            type="button"
                                                            className="btn btn-secondary btn-sm"
                                                            onClick={() => openUserInspect(u.id)}
                                                        >
                                                            Inspect
                                                        </button>
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                        </div>
                    ) : tab === 'payins' ? (
                        <div className="stack-md" style={{ gap: 20 }}>
                            <div>
                                <h1 style={{ fontSize: 26 }}>Sandbox Salary Pay-In Console</h1>
                                <p className="muted" style={{ fontSize: 14, marginTop: 2 }}>
                                    Initiate a sandbox salary payment to a verified, eligible user
                                    and watch the live split engine distribute funds in priority
                                    order.
                                </p>
                            </div>

                            <div className="grid-2">
                                <div className="card">
                                    <h3 style={{ fontSize: 17, marginBottom: 14 }}>
                                        Initiate Salary Pay-In
                                    </h3>
                                    {overview?.environment?.adminTestPayInEnabled === false ? (
                                        <AlertBanner tone="danger">
                                            Admin test salary pay-ins are disabled because live
                                            Paystack credentials are active on this server.
                                        </AlertBanner>
                                    ) : eligibleUsers.length === 0 ? (
                                        <AlertBanner tone="warning">
                                            No eligible users yet. A user must have verified email,
                                            approved KYC, and a provisioned salary collection
                                            account to appear here.
                                        </AlertBanner>
                                    ) : (
                                        <form className="form-stack" onSubmit={handleInitiatePayIn}>
                                            <div className="field">
                                                <label htmlFor="pi-user">
                                                    Select Eligible User
                                                </label>
                                                <select
                                                    id="pi-user"
                                                    className="select"
                                                    value={selectedPayInUserId}
                                                    onChange={(e) =>
                                                        setSelectedPayInUserId(e.target.value)
                                                    }
                                                    required
                                                >
                                                    {eligibleUsers.map((u) => (
                                                        <option key={u.id} value={u.id}>
                                                            {u.firstName} {u.lastName} ({u.email}) —{' '}
                                                            {u.salaryAccount?.accountNumber}
                                                        </option>
                                                    ))}
                                                </select>
                                            </div>
                                            <div className="field">
                                                <label htmlFor="pi-amount">Salary Amount (NGN)</label>
                                                <input
                                                    id="pi-amount"
                                                    type="number"
                                                    min="1"
                                                    step="0.01"
                                                    className="input"
                                                    value={payInAmountNaira}
                                                    onChange={(e) =>
                                                        setPayInAmountNaira(e.target.value)
                                                    }
                                                    required
                                                />
                                            </div>
                                            <div className="field">
                                                <label htmlFor="pi-note">
                                                    Test Run Note (optional)
                                                </label>
                                                <input
                                                    id="pi-note"
                                                    className="input"
                                                    placeholder="e.g. Monthly payroll test"
                                                    value={payInNote}
                                                    onChange={(e) => setPayInNote(e.target.value)}
                                                />
                                            </div>
                                            <button
                                                type="submit"
                                                className="btn btn-brand"
                                                disabled={submittingPayIn}
                                            >
                                                <Send size={15} />
                                                {submittingPayIn
                                                    ? 'Confirming Pay-In & Executing Split...'
                                                    : 'Confirm Sandbox Salary Pay-In'}
                                            </button>
                                        </form>
                                    )}
                                </div>

                                <div className="card">
                                    <h3 style={{ fontSize: 17, marginBottom: 12 }}>
                                        Selected User Configuration Preview
                                    </h3>
                                    {!selectedPayInUserDetail ? (
                                        <p className="muted" style={{ fontSize: 13.5 }}>
                                            Select an eligible user to inspect their salary account
                                            and active split rules before triggering a pay-in.
                                        </p>
                                    ) : (
                                        <div className="stack-sm">
                                            <div className="row-between">
                                                <span className="muted">Salary Account</span>
                                                <strong className="mono">
                                                    {selectedPayInUserDetail.user.salaryAccount
                                                        ?.bankName}{' '}
                                                    ·{' '}
                                                    {selectedPayInUserDetail.user.salaryAccount
                                                        ?.accountNumber}
                                                </strong>
                                            </div>
                                            <div className="row-between">
                                                <span className="muted">Current Balance</span>
                                                <strong>
                                                    {formatNaira(
                                                        selectedPayInUserDetail.user.salaryAccount
                                                            ?.availableBalanceKobo || 0
                                                    )}
                                                </strong>
                                            </div>
                                            <div style={{ marginTop: 10 }}>
                                                <strong style={{ fontSize: 13.5 }}>
                                                    Active Split Rules (
                                                    {
                                                        selectedPayInUserDetail.splitRules.filter(
                                                            (r) => r.status === 'active'
                                                        ).length
                                                    }
                                                    )
                                                </strong>
                                                {selectedPayInUserDetail.splitRules.filter(
                                                    (r) => r.status === 'active'
                                                ).length === 0 ? (
                                                    <p className="muted" style={{ fontSize: 12.5, marginTop: 6 }}>
                                                        No active split rules configured. Funds will
                                                        remain in the user&apos;s salary account.
                                                    </p>
                                                ) : (
                                                    <div className="stack-sm" style={{ marginTop: 8 }}>
                                                        {selectedPayInUserDetail.splitRules
                                                            .filter((r) => r.status === 'active')
                                                            .map((r) => (
                                                                <div
                                                                    key={r.id}
                                                                    className="row-between"
                                                                    style={{
                                                                        fontSize: 13,
                                                                        padding: '8px 10px',
                                                                        background: 'var(--bg-canvas)',
                                                                        borderRadius: 8,
                                                                    }}
                                                                >
                                                                    <span>
                                                                        <strong>P{r.priority}</strong>{' '}
                                                                        {r.name} →{' '}
                                                                        {r.destination?.name}
                                                                    </span>
                                                                    <strong>
                                                                        {r.ruleType === 'percentage'
                                                                            ? `${r.percentage}%`
                                                                            : formatNaira(
                                                                                  r.fixedAmountKobo
                                                                              )}
                                                                    </strong>
                                                                </div>
                                                            ))}
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            </div>

                            {lastPayInResult && (
                                <div className="card">
                                    <div className="row-between" style={{ marginBottom: 12 }}>
                                        <h3 style={{ fontSize: 17 }}>
                                            Latest Pay-In Split Outcome
                                        </h3>
                                        <StatusBadge
                                            status={
                                                lastPayInResult.splitExecution?.status || 'confirmed'
                                            }
                                        />
                                    </div>
                                    <p style={{ fontSize: 13.5, marginBottom: 12 }}>
                                        Confirmed{' '}
                                        <strong>
                                            {formatNaira(lastPayInResult.salaryPayment.amountKobo)}
                                        </strong>{' '}
                                        (Ref:{' '}
                                        <span className="mono">
                                            {lastPayInResult.salaryPayment.providerReference}
                                        </span>
                                        )
                                        {lastPayInResult.splitExecution && (
                                            <>
                                                {' · '}Wallets:{' '}
                                                <strong>
                                                    {formatNaira(
                                                        lastPayInResult.splitExecution
                                                            .allocatedWalletsKobo
                                                    )}
                                                </strong>
                                                {' · '}Beneficiaries:{' '}
                                                <strong>
                                                    {formatNaira(
                                                        lastPayInResult.splitExecution
                                                            .allocatedBeneficiariesKobo
                                                    )}
                                                </strong>
                                                {' · '}Remaining:{' '}
                                                <strong>
                                                    {formatNaira(
                                                        lastPayInResult.splitExecution.remainingKobo
                                                    )}
                                                </strong>
                                            </>
                                        )}
                                    </p>
                                    {lastPayInResult.splitExecution?.items?.length > 0 && (
                                        <div className="table-wrap">
                                            <table className="data-table">
                                                <thead>
                                                    <tr>
                                                        <th>Priority</th>
                                                        <th>Rule</th>
                                                        <th>Destination</th>
                                                        <th>Requested</th>
                                                        <th>Allocated</th>
                                                        <th>Status</th>
                                                    </tr>
                                                </thead>
                                                <tbody>
                                                    {lastPayInResult.splitExecution.items.map(
                                                        (item) => (
                                                            <tr key={item.id}>
                                                                <td>P{item.priority}</td>
                                                                <td>{item.ruleName}</td>
                                                                <td>{item.destinationLabel}</td>
                                                                <td>
                                                                    {formatNaira(
                                                                        item.requestedAmountKobo
                                                                    )}
                                                                </td>
                                                                <td>
                                                                    {formatNaira(
                                                                        item.actualAmountKobo
                                                                    )}
                                                                </td>
                                                                <td>
                                                                    <StatusBadge
                                                                        status={item.status}
                                                                    />
                                                                    {item.skipOrFailureReason && (
                                                                        <div
                                                                            className="muted"
                                                                            style={{ fontSize: 11.5 }}
                                                                        >
                                                                            {item.skipOrFailureReason}
                                                                        </div>
                                                                    )}
                                                                </td>
                                                            </tr>
                                                        )
                                                    )}
                                                </tbody>
                                            </table>
                                        </div>
                                    )}
                                </div>
                            )}

                            <div className="card">
                                <h3 style={{ fontSize: 17, marginBottom: 14 }}>
                                    Admin Pay-In History
                                </h3>
                                {!payInRuns.length ? (
                                    <EmptyState
                                        icon={Send}
                                        title="No admin pay-in runs yet"
                                        description="Initiated sandbox pay-ins will appear here with clickable split breakdowns."
                                    />
                                ) : (
                                    <div className="table-wrap">
                                        <table className="data-table">
                                            <thead>
                                                <tr>
                                                    <th>Date</th>
                                                    <th>User</th>
                                                    <th>Amount</th>
                                                    <th>Reference</th>
                                                    <th>Split Status</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {payInRuns.map((r) => (
                                                    <tr
                                                        key={r.id}
                                                        className="clickable"
                                                        onClick={() => openRunDetail(r.id)}
                                                    >
                                                        <td>{formatDateTime(r.receivedAt)}</td>
                                                        <td>{r.userName}</td>
                                                        <td>{formatNaira(r.amountKobo)}</td>
                                                        <td className="mono" style={{ fontSize: 12 }}>
                                                            {r.providerReference}
                                                        </td>
                                                        <td>
                                                            <StatusBadge
                                                                status={r.splitStatus || 'confirmed'}
                                                            />
                                                        </td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                )}
                            </div>
                        </div>
                    ) : tab === 'salary_txs' ? (
                        <div className="card">
                            <h2 style={{ fontSize: 20, marginBottom: 14 }}>
                                Platform Salary Transactions
                            </h2>
                            <div className="table-wrap">
                                <table className="data-table">
                                    <thead>
                                        <tr>
                                            <th>Date</th>
                                            <th>User</th>
                                            <th>Source</th>
                                            <th>Amount</th>
                                            <th>Reference</th>
                                            <th>Split Status</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {salaryTxs.map((tx) => (
                                            <tr
                                                key={tx.id}
                                                className="clickable"
                                                onClick={() => openRunDetail(tx.id)}
                                            >
                                                <td>{formatDateTime(tx.receivedAt)}</td>
                                                <td>
                                                    <strong>{tx.userName}</strong>
                                                    <div className="muted" style={{ fontSize: 12 }}>
                                                        {tx.userEmail}
                                                    </div>
                                                </td>
                                                <td>
                                                    <span className="badge badge-neutral">
                                                        {tx.source === 'admin_test'
                                                            ? 'Admin Sandbox'
                                                            : 'Webhook'}
                                                    </span>
                                                </td>
                                                <td>{formatNaira(tx.amountKobo)}</td>
                                                <td className="mono" style={{ fontSize: 12 }}>
                                                    {tx.providerReference}
                                                </td>
                                                <td>
                                                    <StatusBadge
                                                        status={tx.splitStatus || tx.status}
                                                    />
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    ) : tab === 'audit' ? (
                        <div className="card">
                            <h2 style={{ fontSize: 20, marginBottom: 14 }}>Audit Logs</h2>
                            <div className="table-wrap">
                                <table className="data-table">
                                    <thead>
                                        <tr>
                                            <th>Timestamp</th>
                                            <th>Actor</th>
                                            <th>Role</th>
                                            <th>Action</th>
                                            <th>Target</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {auditLogs.map((log) => (
                                            <tr key={log.id}>
                                                <td>{formatDateTime(log.createdAt)}</td>
                                                <td>{log.actorEmail || 'System'}</td>
                                                <td>
                                                    <span className="badge badge-neutral">
                                                        {log.actorRole}
                                                    </span>
                                                </td>
                                                <td className="mono" style={{ fontSize: 12.5 }}>
                                                    {log.action}
                                                </td>
                                                <td className="muted" style={{ fontSize: 12 }}>
                                                    {log.targetType || '—'}
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    ) : (
                        <div className="grid-2">
                            <div className="card">
                                <h3 style={{ fontSize: 17, marginBottom: 14 }}>Admin Profile</h3>
                                <form className="form-stack" onSubmit={handleAdminProfileSave}>
                                    <div className="field">
                                        <label htmlFor="ap-first">First Name</label>
                                        <input
                                            id="ap-first"
                                            className="input"
                                            value={adminProfile.firstName}
                                            onChange={(e) =>
                                                setAdminProfile({
                                                    ...adminProfile,
                                                    firstName: e.target.value,
                                                })
                                            }
                                            required
                                        />
                                    </div>
                                    <div className="field">
                                        <label htmlFor="ap-last">Last Name</label>
                                        <input
                                            id="ap-last"
                                            className="input"
                                            value={adminProfile.lastName}
                                            onChange={(e) =>
                                                setAdminProfile({
                                                    ...adminProfile,
                                                    lastName: e.target.value,
                                                })
                                            }
                                            required
                                        />
                                    </div>
                                    <div className="field">
                                        <label htmlFor="ap-phone">Phone Number</label>
                                        <input
                                            id="ap-phone"
                                            className="input"
                                            value={adminProfile.phoneNumber}
                                            onChange={(e) =>
                                                setAdminProfile({
                                                    ...adminProfile,
                                                    phoneNumber: e.target.value,
                                                })
                                            }
                                        />
                                    </div>
                                    <button type="submit" className="btn btn-primary">
                                        Save Admin Profile
                                    </button>
                                </form>
                            </div>

                            <div className="card">
                                <h3 style={{ fontSize: 17, marginBottom: 14 }}>
                                    Change Admin Password
                                </h3>
                                <form className="form-stack" onSubmit={handleAdminPasswordChange}>
                                    <div className="field">
                                        <label htmlFor="apw-cur">Current Password</label>
                                        <input
                                            id="apw-cur"
                                            type="password"
                                            className="input"
                                            value={adminPass.currentPassword}
                                            onChange={(e) =>
                                                setAdminPass({
                                                    ...adminPass,
                                                    currentPassword: e.target.value,
                                                })
                                            }
                                            required
                                        />
                                    </div>
                                    <div className="field">
                                        <label htmlFor="apw-new">New Password</label>
                                        <input
                                            id="apw-new"
                                            type="password"
                                            className="input"
                                            value={adminPass.newPassword}
                                            onChange={(e) =>
                                                setAdminPass({
                                                    ...adminPass,
                                                    newPassword: e.target.value,
                                                })
                                            }
                                            required
                                        />
                                    </div>
                                    <div className="field">
                                        <label htmlFor="apw-conf">Confirm New Password</label>
                                        <input
                                            id="apw-conf"
                                            type="password"
                                            className="input"
                                            value={adminPass.confirmPassword}
                                            onChange={(e) =>
                                                setAdminPass({
                                                    ...adminPass,
                                                    confirmPassword: e.target.value,
                                                })
                                            }
                                            required
                                        />
                                    </div>
                                    <button type="submit" className="btn btn-primary">
                                        Update Password
                                    </button>
                                </form>
                            </div>
                        </div>
                    )}
                </main>
            </div>

            {/* Inspect User Modal */}
            <Modal
                open={inspectOpen}
                onClose={() => setInspectOpen(false)}
                title={
                    inspectData
                        ? `${inspectData.user.firstName} ${inspectData.user.lastName}`
                        : 'User Details'
                }
                subtitle={inspectData?.user?.email || ''}
                large
            >
                {inspectLoading || !inspectData ? (
                    <LoadingState label="Loading user configuration..." />
                ) : (
                    <div className="stack-md">
                        <div className="row-between">
                            <StatusBadge status={inspectData.user.kycStatus} />
                            {inspectData.user.kycStatus === 'pending_review' && (
                                <div className="row">
                                    <button
                                        type="button"
                                        className="btn btn-brand btn-sm"
                                        onClick={() =>
                                            handleKycDecision(inspectData.user.id, 'approve')
                                        }
                                    >
                                        <CheckCircle2 size={14} /> Approve KYC
                                    </button>
                                    <button
                                        type="button"
                                        className="btn btn-danger btn-sm"
                                        onClick={() =>
                                            handleKycDecision(inspectData.user.id, 'reject')
                                        }
                                    >
                                        <XCircle size={14} /> Reject KYC
                                    </button>
                                </div>
                            )}
                        </div>

                        <div className="grid-3">
                            <div className="stat-card">
                                <span className="stat-label">Wallets</span>
                                <strong>{inspectData.wallets.length}</strong>
                            </div>
                            <div className="stat-card">
                                <span className="stat-label">Beneficiaries</span>
                                <strong>{inspectData.beneficiaries.length}</strong>
                            </div>
                            <div className="stat-card">
                                <span className="stat-label">Split Rules</span>
                                <strong>{inspectData.splitRules.length}</strong>
                            </div>
                        </div>

                        {inspectData.splitRules.length > 0 && (
                            <div>
                                <h4 style={{ fontSize: 14, marginBottom: 8 }}>Split Rules</h4>
                                <div className="stack-sm">
                                    {inspectData.splitRules.map((r) => (
                                        <div
                                            key={r.id}
                                            className="row-between"
                                            style={{
                                                padding: '8px 12px',
                                                border: '1px solid var(--border-default)',
                                                borderRadius: 10,
                                                fontSize: 13,
                                            }}
                                        >
                                            <span>
                                                <strong>P{r.priority}</strong> · {r.name} →{' '}
                                                {r.destination?.name}
                                            </span>
                                            <div className="row">
                                                <strong>
                                                    {r.ruleType === 'percentage'
                                                        ? `${r.percentage}%`
                                                        : formatNaira(r.fixedAmountKobo)}
                                                </strong>
                                                <StatusBadge status={r.status} />
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>
                )}
            </Modal>

            {/* Salary Transaction / Run Detail Modal */}
            <Modal
                open={runDetailOpen}
                onClose={() => setRunDetailOpen(false)}
                title="Salary Pay-In & Split Breakdown"
                subtitle={runDetail?.salaryTransaction?.providerReference || ''}
                large
            >
                {runDetailLoading || !runDetail ? (
                    <LoadingState label="Loading run breakdown..." />
                ) : (
                    <div className="stack-md">
                        <div className="grid-3">
                            <div className="stat-card">
                                <span className="stat-label">Confirmed Salary</span>
                                <strong>
                                    {formatNaira(runDetail.salaryTransaction.amountKobo)}
                                </strong>
                            </div>
                            <div className="stat-card">
                                <span className="stat-label">User</span>
                                <strong>{runDetail.salaryTransaction.userName}</strong>
                            </div>
                            <div className="stat-card">
                                <span className="stat-label">Source</span>
                                <strong>{runDetail.salaryTransaction.source}</strong>
                            </div>
                        </div>

                        {runDetail.splitExecution ? (
                            <div className="table-wrap">
                                <table className="data-table">
                                    <thead>
                                        <tr>
                                            <th>Priority</th>
                                            <th>Rule</th>
                                            <th>Destination</th>
                                            <th>Requested</th>
                                            <th>Allocated</th>
                                            <th>Status</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {runDetail.splitExecution.items.map((item) => (
                                            <tr key={item.id}>
                                                <td>P{item.priority}</td>
                                                <td>{item.ruleName}</td>
                                                <td>{item.destinationLabel}</td>
                                                <td>{formatNaira(item.requestedAmountKobo)}</td>
                                                <td>{formatNaira(item.actualAmountKobo)}</td>
                                                <td>
                                                    <StatusBadge status={item.status} />
                                                    {item.skipOrFailureReason && (
                                                        <div className="muted" style={{ fontSize: 11.5 }}>
                                                            {item.skipOrFailureReason}
                                                        </div>
                                                    )}
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        ) : (
                            <p className="muted" style={{ fontSize: 13.5 }}>
                                No automatic split execution was triggered for this salary payment.
                            </p>
                        )}
                    </div>
                )}
            </Modal>
        </div>
    );
}
