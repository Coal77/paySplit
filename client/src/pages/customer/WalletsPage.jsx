import { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, Wallet, ArrowLeftRight, Trash2, Pencil, Split } from 'lucide-react';
import { apiFetch } from '../../api/client.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { formatNaira, nairaToKobo, koboToNairaInput, formatDateTime } from '../../utils/format.js';
import {
    AlertBanner,
    EmptyState,
    LoadingState,
    Modal,
    StatusBadge,
} from '../../components/UI.jsx';

const CATEGORIES = ['Savings', 'Emergency', 'Rent', 'Bills', 'Education', 'Travel', 'Investment', 'Other'];

export function WalletsPage() {
    const navigate = useNavigate();
    const { user } = useAuth();
    const [wallets, setWallets] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [toast, setToast] = useState('');

    // Create / Edit modal
    const [createOpen, setCreateOpen] = useState(false);
    const [editingWallet, setEditingWallet] = useState(null);
    const [form, setForm] = useState({ name: '', category: 'Savings', targetNaira: '', description: '' });
    const [saving, setSaving] = useState(false);

    // Detail + Move to Salary modal
    const [detailOpen, setDetailOpen] = useState(false);
    const [detail, setDetail] = useState(null);
    const [detailLoading, setDetailLoading] = useState(false);
    const [moveAmountNaira, setMoveAmountNaira] = useState('');
    const [moving, setMoving] = useState(false);

    const loadWallets = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            const res = await apiFetch('/wallets');
            setWallets(res.data.wallets || []);
        } catch (err) {
            setError(err.message || 'Could not load wallets.');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        loadWallets();
    }, [loadWallets]);

    function openCreateModal() {
        setEditingWallet(null);
        setForm({ name: '', category: 'Savings', targetNaira: '', description: '' });
        setError('');
        setCreateOpen(true);
    }

    function openEditModal(w) {
        setEditingWallet(w);
        setForm({
            name: w.name,
            category: w.category,
            targetNaira: w.targetAmountKobo ? koboToNairaInput(w.targetAmountKobo) : '',
            description: w.description || '',
        });
        setError('');
        setCreateOpen(true);
    }

    async function handleSaveWallet(e, { createRuleAfter = false } = {}) {
        e?.preventDefault();
        setError('');
        setToast('');

        const targetAmountKobo = form.targetNaira.trim() ? nairaToKobo(form.targetNaira) : null;
        if (form.targetNaira.trim() && !targetAmountKobo) {
            setError('Target amount must be a valid positive number.');
            return;
        }

        setSaving(true);
        try {
            const payload = {
                name: form.name.trim(),
                category: form.category,
                targetAmountKobo,
                description: form.description.trim() || null,
            };

            let saved;
            if (editingWallet) {
                const res = await apiFetch(`/wallets/${editingWallet.id}`, {
                    method: 'PATCH',
                    body: payload,
                });
                saved = res.data.wallet;
                setToast('Wallet updated successfully.');
            } else {
                const res = await apiFetch('/wallets', { method: 'POST', body: payload });
                saved = res.data.wallet;
                setToast('Wallet created successfully.');
            }

            setCreateOpen(false);
            await loadWallets();

            if (createRuleAfter && saved?.id) {
                navigate(`/splits?destinationType=wallet&destinationId=${saved.id}`);
            }
        } catch (err) {
            setError(err.message || 'Could not save wallet.');
        } finally {
            setSaving(false);
        }
    }

    async function openWalletDetail(walletId) {
        setDetailOpen(true);
        setDetailLoading(true);
        setMoveAmountNaira('');
        setError('');
        try {
            const res = await apiFetch(`/wallets/${walletId}`);
            setDetail(res.data.wallet);
        } catch (err) {
            setError(err.message || 'Could not load wallet details.');
        } finally {
            setDetailLoading(false);
        }
    }

    async function handleMoveToSalary(e) {
        e.preventDefault();
        if (!detail) return;
        const amountKobo = nairaToKobo(moveAmountNaira);
        if (!amountKobo) {
            setError('Enter a valid positive amount in Naira.');
            return;
        }
        setMoving(true);
        setError('');
        setToast('');
        try {
            const res = await apiFetch(`/wallets/${detail.id}/move-to-salary`, {
                method: 'POST',
                headers: { 'Idempotency-Key': `w2s_${detail.id}_${Date.now()}` },
                body: { amountKobo },
            });
            setToast(res.message || 'Funds moved back to salary account.');
            setMoveAmountNaira('');
            await Promise.all([loadWallets(), openWalletDetail(detail.id)]);
        } catch (err) {
            setError(err.message || 'Unable to move funds.');
        } finally {
            setMoving(false);
        }
    }

    async function handleArchiveWallet(walletId) {
        if (!window.confirm('Archive this empty wallet? Historical records will be preserved.')) {
            return;
        }
        setError('');
        try {
            await apiFetch(`/wallets/${walletId}`, { method: 'DELETE' });
            setDetailOpen(false);
            setToast('Wallet archived.');
            await loadWallets();
        } catch (err) {
            setError(err.message || 'Unable to archive wallet.');
        }
    }

    return (
        <div className="stack-md" style={{ gap: 20 }}>
            <div className="row-between">
                <div>
                    <h1 style={{ fontSize: 26 }}>Wallets</h1>
                    <p className="muted" style={{ fontSize: 14, marginTop: 2 }}>
                        Organize salary allocations into goal-based internal wallets with optional
                        savings targets.
                    </p>
                </div>
                <button type="button" className="btn btn-primary" onClick={openCreateModal}>
                    <Plus size={16} /> New Wallet
                </button>
            </div>

            {toast && <AlertBanner tone="success">{toast}</AlertBanner>}
            {error && <AlertBanner tone="danger">{error}</AlertBanner>}

            {loading ? (
                <LoadingState label="Loading wallets..." />
            ) : wallets.length === 0 ? (
                <div className="card">
                    <EmptyState
                        icon={Wallet}
                        title="No wallets created yet"
                        description="Create wallets for Savings, Emergency, Rent, Bills, or Travel and attach automated split rules."
                        action={
                            <button type="button" className="btn btn-primary" onClick={openCreateModal}>
                                <Plus size={16} /> Create Your First Wallet
                            </button>
                        }
                    />
                </div>
            ) : (
                <div className="grid-3">
                    {wallets.map((w) => (
                        <div key={w.id} className="card stack-md" style={{ gap: 14 }}>
                            <div className="row-between">
                                <span className="badge badge-neutral">{w.category}</span>
                                {w.splitRule ? (
                                    <StatusBadge status={w.splitRule.status} label={`Rule: ${w.splitRule.status}`} />
                                ) : (
                                    <span className="muted" style={{ fontSize: 12 }}>
                                        No rule linked
                                    </span>
                                )}
                            </div>

                            <div>
                                <h3 style={{ fontSize: 18 }}>{w.name}</h3>
                                <div
                                    style={{
                                        fontSize: 26,
                                        fontWeight: 800,
                                        fontFamily: 'var(--font-display)',
                                        marginTop: 6,
                                    }}
                                >
                                    {formatNaira(w.availableBalanceKobo)}
                                </div>
                            </div>

                            {w.targetAmountKobo && (
                                <div>
                                    <div className="progress-track">
                                        <div
                                            className="progress-fill"
                                            style={{ width: `${w.targetProgressPercent || 0}%` }}
                                        />
                                    </div>
                                    <div
                                        className="row-between muted"
                                        style={{ fontSize: 12, marginTop: 5 }}
                                    >
                                        <span>{w.targetProgressPercent || 0}% of target</span>
                                        <span>{formatNaira(w.targetAmountKobo)}</span>
                                    </div>
                                </div>
                            )}

                            <div className="row-between" style={{ marginTop: 'auto', paddingTop: 6 }}>
                                <button
                                    type="button"
                                    className="btn btn-secondary btn-sm"
                                    onClick={() => openWalletDetail(w.id)}
                                >
                                    View Details
                                </button>
                                {!w.hasSplitRule ? (
                                    <button
                                        type="button"
                                        className="btn btn-ghost btn-sm"
                                        onClick={() =>
                                            navigate(
                                                `/splits?destinationType=wallet&destinationId=${w.id}`
                                            )
                                        }
                                    >
                                        <Split size={14} /> Add Rule
                                    </button>
                                ) : (
                                    <button
                                        type="button"
                                        className="btn btn-ghost btn-sm"
                                        onClick={() => openEditModal(w)}
                                    >
                                        <Pencil size={14} /> Edit
                                    </button>
                                )}
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {/* Create / Edit Wallet Modal */}
            <Modal
                open={createOpen}
                onClose={() => !saving && setCreateOpen(false)}
                title={editingWallet ? 'Edit Wallet' : 'Create Wallet'}
                subtitle="Targets are informational and never lock your funds."
            >
                <form className="form-stack" onSubmit={(e) => handleSaveWallet(e)}>
                    <div className="field">
                        <label htmlFor="w-name">Wallet Name</label>
                        <input
                            id="w-name"
                            className="input"
                            placeholder="e.g. Emergency Fund"
                            value={form.name}
                            onChange={(e) => setForm({ ...form, name: e.target.value })}
                            required
                        />
                    </div>
                    <div className="form-row">
                        <div className="field">
                            <label htmlFor="w-cat">Category</label>
                            <select
                                id="w-cat"
                                className="select"
                                value={form.category}
                                onChange={(e) => setForm({ ...form, category: e.target.value })}
                            >
                                {CATEGORIES.map((c) => (
                                    <option key={c} value={c}>
                                        {c}
                                    </option>
                                ))}
                            </select>
                        </div>
                        <div className="field">
                            <label htmlFor="w-target">Target Amount (NGN, optional)</label>
                            <input
                                id="w-target"
                                type="number"
                                min="0"
                                step="0.01"
                                className="input"
                                placeholder="e.g. 500000"
                                value={form.targetNaira}
                                onChange={(e) => setForm({ ...form, targetNaira: e.target.value })}
                            />
                        </div>
                    </div>
                    <div className="field">
                        <label htmlFor="w-desc">Description (optional)</label>
                        <textarea
                            id="w-desc"
                            className="textarea"
                            rows={2}
                            placeholder="What is this wallet for?"
                            value={form.description}
                            onChange={(e) => setForm({ ...form, description: e.target.value })}
                        />
                    </div>
                    <div className="row-between" style={{ marginTop: 6 }}>
                        <button type="submit" className="btn btn-primary" disabled={saving}>
                            {saving ? 'Saving...' : editingWallet ? 'Save Changes' : 'Save Wallet'}
                        </button>
                        {!editingWallet && (
                            <button
                                type="button"
                                className="btn btn-brand"
                                disabled={saving}
                                onClick={(e) => handleSaveWallet(e, { createRuleAfter: true })}
                            >
                                Save & Create Split Rule
                            </button>
                        )}
                    </div>
                </form>
            </Modal>

            {/* Wallet Detail Modal */}
            <Modal
                open={detailOpen}
                onClose={() => setDetailOpen(false)}
                title={detail?.name || 'Wallet Detail'}
                subtitle={detail ? `${detail.category} Wallet` : ''}
                large
            >
                {detailLoading || !detail ? (
                    <LoadingState label="Loading wallet details..." />
                ) : (
                    <div className="stack-md">
                        <div className="grid-3">
                            <div className="stat-card">
                                <span className="stat-label">Available Balance</span>
                                <strong style={{ fontSize: 20 }}>
                                    {formatNaira(detail.availableBalanceKobo)}
                                </strong>
                            </div>
                            <div className="stat-card">
                                <span className="stat-label">Total Allocated</span>
                                <strong style={{ fontSize: 20 }}>
                                    {formatNaira(detail.totalAllocatedKobo)}
                                </strong>
                            </div>
                            <div className="stat-card">
                                <span className="stat-label">Moved to Salary</span>
                                <strong style={{ fontSize: 20 }}>
                                    {formatNaira(detail.totalMovedToSalaryKobo)}
                                </strong>
                            </div>
                        </div>

                        {/* Move to Salary Account (FR-11) */}
                        <div
                            style={{
                                background: 'var(--bg-canvas)',
                                border: '1px solid var(--border-default)',
                                borderRadius: 12,
                                padding: 16,
                            }}
                        >
                            <div className="row" style={{ marginBottom: 8 }}>
                                <ArrowLeftRight size={16} color="#33a7f5" />
                                <strong style={{ fontSize: 14 }}>Move to Salary Account</strong>
                            </div>
                            <p className="muted" style={{ fontSize: 12.5, marginBottom: 12 }}>
                                Internal movement back to your dedicated salary collection account
                                (₦0.00 fee).
                            </p>
                            {user?.kycStatus !== 'approved' ? (
                                <span className="muted" style={{ fontSize: 13 }}>
                                    Complete KYC verification to move funds back to your salary
                                    account.
                                </span>
                            ) : (
                                <form className="row" onSubmit={handleMoveToSalary}>
                                    <input
                                        type="number"
                                        min="1"
                                        step="0.01"
                                        className="input"
                                        placeholder="Amount in NGN"
                                        value={moveAmountNaira}
                                        onChange={(e) => setMoveAmountNaira(e.target.value)}
                                        style={{ maxWidth: 220 }}
                                        required
                                    />
                                    <button
                                        type="submit"
                                        className="btn btn-primary btn-sm"
                                        disabled={moving || detail.availableBalanceKobo <= 0}
                                    >
                                        {moving ? 'Moving...' : 'Move to Salary Account'}
                                    </button>
                                </form>
                            )}
                        </div>

                        {/* Recent Wallet Activity */}
                        <div>
                            <h4 style={{ fontSize: 15, marginBottom: 10 }}>Recent Activity</h4>
                            {!detail.recentActivity?.length ? (
                                <p className="muted" style={{ fontSize: 13 }}>
                                    No transactions recorded for this wallet yet.
                                </p>
                            ) : (
                                <div className="table-wrap">
                                    <table className="data-table">
                                        <thead>
                                            <tr>
                                                <th>Date</th>
                                                <th>Description</th>
                                                <th>Amount</th>
                                                <th>Status</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {detail.recentActivity.map((act) => (
                                                <tr key={act.id}>
                                                    <td>{formatDateTime(act.createdAt)}</td>
                                                    <td>{act.description}</td>
                                                    <td>
                                                        {act.direction === 'credit' ? '+' : '-'}
                                                        {formatNaira(act.amountKobo)}
                                                    </td>
                                                    <td>
                                                        <StatusBadge status={act.status} />
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </div>

                        <div className="row-between" style={{ paddingTop: 8 }}>
                            <button
                                type="button"
                                className="btn btn-danger btn-sm"
                                onClick={() => handleArchiveWallet(detail.id)}
                            >
                                <Trash2 size={14} /> Remove Wallet
                            </button>
                            <div className="row">
                                <button
                                    type="button"
                                    className="btn btn-secondary btn-sm"
                                    onClick={() => {
                                        setDetailOpen(false);
                                        openEditModal(detail);
                                    }}
                                >
                                    Edit Wallet
                                </button>
                                <button
                                    type="button"
                                    className="btn btn-brand btn-sm"
                                    onClick={() => {
                                        setDetailOpen(false);
                                        navigate(
                                            `/splits?destinationType=wallet&destinationId=${detail.id}`
                                        );
                                    }}
                                >
                                    {detail.hasSplitRule ? 'Reconfigure Rule' : 'Create Split Rule'}
                                </button>
                            </div>
                        </div>
                    </div>
                )}
            </Modal>
        </div>
    );
}
