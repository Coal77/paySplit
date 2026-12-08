import { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, Users, Trash2, CheckCircle2, Split, Search } from 'lucide-react';
import { apiFetch } from '../../api/client.js';
import { formatNaira, formatDateTime } from '../../utils/format.js';
import {
    AlertBanner,
    EmptyState,
    LoadingState,
    Modal,
    StatusBadge,
} from '../../components/UI.jsx';

const CATEGORIES = ['Family', 'Personal', 'Rent', 'Utilities', 'Education', 'Bills', 'Other'];

export function BeneficiariesPage() {
    const navigate = useNavigate();
    const [beneficiaries, setBeneficiaries] = useState([]);
    const [banks, setBanks] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [toast, setToast] = useState('');

    // Create modal
    const [createOpen, setCreateOpen] = useState(false);
    const [form, setForm] = useState({
        name: '',
        category: 'Family',
        bankCode: '',
        accountNumber: '',
        narration: '',
    });
    const [resolvedName, setResolvedName] = useState('');
    const [resolving, setResolving] = useState(false);
    const [saving, setSaving] = useState(false);

    // Detail modal
    const [detailOpen, setDetailOpen] = useState(false);
    const [detail, setDetail] = useState(null);
    const [detailLoading, setDetailLoading] = useState(false);

    const loadBeneficiaries = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            const res = await apiFetch('/beneficiaries');
            setBeneficiaries(res.data.beneficiaries || []);
        } catch (err) {
            setError(err.message || 'Could not load beneficiaries.');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        loadBeneficiaries();
    }, [loadBeneficiaries]);

    async function ensureBanksLoaded() {
        if (banks.length > 0) return;
        try {
            const res = await apiFetch('/banks');
            setBanks(res.data.banks || []);
        } catch (err) {
            setError(err.message || 'Could not fetch supported Nigerian banks from Paystack.');
        }
    }

    async function openCreateModal() {
        setError('');
        setResolvedName('');
        setForm({ name: '', category: 'Family', bankCode: '', accountNumber: '', narration: '' });
        setCreateOpen(true);
        await ensureBanksLoaded();
    }

    async function handleResolveAccount() {
        setError('');
        setResolvedName('');
        if (!form.bankCode || !/^\d{10}$/.test(form.accountNumber.trim())) {
            setError('Select a bank and enter a valid 10-digit account number first.');
            return;
        }
        setResolving(true);
        try {
            const res = await apiFetch('/banks/resolve', {
                method: 'POST',
                body: { bankCode: form.bankCode, accountNumber: form.accountNumber.trim() },
            });
            setResolvedName(res.data.accountName);
            if (!form.name.trim()) {
                setForm((prev) => ({ ...prev, name: res.data.accountName }));
            }
        } catch (err) {
            setError(err.message || 'Could not verify bank account details.');
        } finally {
            setResolving(false);
        }
    }

    async function handleSave(e, { createRuleAfter = false } = {}) {
        e?.preventDefault();
        setError('');
        setToast('');
        setSaving(true);
        try {
            const bankObj = banks.find((b) => b.code === form.bankCode);
            const res = await apiFetch('/beneficiaries', {
                method: 'POST',
                body: {
                    name: form.name.trim(),
                    category: form.category,
                    bankCode: form.bankCode,
                    bankName: bankObj?.name,
                    accountNumber: form.accountNumber.trim(),
                    accountName: resolvedName || undefined,
                    narration: form.narration.trim() || null,
                },
            });
            const saved = res.data.beneficiary;
            setCreateOpen(false);
            setToast('Beneficiary verified and saved.');
            await loadBeneficiaries();

            if (createRuleAfter && saved?.id) {
                navigate(`/splits?destinationType=beneficiary&destinationId=${saved.id}`);
            }
        } catch (err) {
            setError(err.message || 'Could not save beneficiary.');
        } finally {
            setSaving(false);
        }
    }

    async function openDetail(id) {
        setDetailOpen(true);
        setDetailLoading(true);
        setError('');
        try {
            const res = await apiFetch(`/beneficiaries/${id}`);
            setDetail(res.data.beneficiary);
        } catch (err) {
            setError(err.message || 'Could not load beneficiary details.');
        } finally {
            setDetailLoading(false);
        }
    }

    async function handleRemove(id) {
        if (!window.confirm('Remove this beneficiary? Past transfer history will be preserved.')) {
            return;
        }
        try {
            await apiFetch(`/beneficiaries/${id}`, { method: 'DELETE' });
            setDetailOpen(false);
            setToast('Beneficiary removed.');
            await loadBeneficiaries();
        } catch (err) {
            setError(err.message || 'Unable to remove beneficiary.');
        }
    }

    return (
        <div className="stack-md" style={{ gap: 20 }}>
            <div className="row-between">
                <div>
                    <h1 style={{ fontSize: 26 }}>Beneficiaries</h1>
                    <p className="muted" style={{ fontSize: 14, marginTop: 2 }}>
                        Save verified external bank recipients powered by Paystack NUBAN lookup.
                    </p>
                </div>
                <button type="button" className="btn btn-primary" onClick={openCreateModal}>
                    <Plus size={16} /> Add Beneficiary
                </button>
            </div>

            {toast && <AlertBanner tone="success">{toast}</AlertBanner>}
            {error && <AlertBanner tone="danger">{error}</AlertBanner>}

            {loading ? (
                <LoadingState label="Loading beneficiaries..." />
            ) : beneficiaries.length === 0 ? (
                <div className="card">
                    <EmptyState
                        icon={Users}
                        title="No beneficiaries saved yet"
                        description="Add family members, landlords, or service providers so PaySplit can pay them automatically on payday."
                        action={
                            <button type="button" className="btn btn-primary" onClick={openCreateModal}>
                                <Plus size={16} /> Add Your First Beneficiary
                            </button>
                        }
                    />
                </div>
            ) : (
                <div className="card">
                    <div className="table-wrap">
                        <table className="data-table">
                            <thead>
                                <tr>
                                    <th>Name</th>
                                    <th>Category</th>
                                    <th>Bank & Account</th>
                                    <th>Linked Rule</th>
                                    <th>Actions</th>
                                </tr>
                            </thead>
                            <tbody>
                                {beneficiaries.map((b) => (
                                    <tr key={b.id}>
                                        <td>
                                            <strong>{b.name}</strong>
                                            <div className="muted" style={{ fontSize: 12 }}>
                                                {b.accountName}
                                            </div>
                                        </td>
                                        <td>
                                            <span className="badge badge-neutral">{b.category}</span>
                                        </td>
                                        <td>
                                            <div>{b.bankName}</div>
                                            <div className="mono muted" style={{ fontSize: 12 }}>
                                                {b.maskedAccountNumber}
                                            </div>
                                        </td>
                                        <td>
                                            {b.splitRule ? (
                                                <StatusBadge
                                                    status={b.splitRule.status}
                                                    label={b.splitRule.name}
                                                />
                                            ) : (
                                                <span className="muted" style={{ fontSize: 12.5 }}>
                                                    None
                                                </span>
                                            )}
                                        </td>
                                        <td>
                                            <div className="row">
                                                <button
                                                    type="button"
                                                    className="btn btn-secondary btn-sm"
                                                    onClick={() => openDetail(b.id)}
                                                >
                                                    Details
                                                </button>
                                                {!b.hasSplitRule && (
                                                    <button
                                                        type="button"
                                                        className="btn btn-ghost btn-sm"
                                                        onClick={() =>
                                                            navigate(
                                                                `/splits?destinationType=beneficiary&destinationId=${b.id}`
                                                            )
                                                        }
                                                    >
                                                        <Split size={14} /> Add Rule
                                                    </button>
                                                )}
                                            </div>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {/* Add Beneficiary Modal */}
            <Modal
                open={createOpen}
                onClose={() => !saving && setCreateOpen(false)}
                title="Add Beneficiary"
                subtitle="Account numbers are verified via Paystack and masked after saving."
            >
                <form className="form-stack" onSubmit={(e) => handleSave(e)}>
                    <div className="form-row">
                        <div className="field">
                            <label htmlFor="b-bank">Bank</label>
                            <select
                                id="b-bank"
                                className="select"
                                value={form.bankCode}
                                onChange={(e) => {
                                    setForm({ ...form, bankCode: e.target.value });
                                    setResolvedName('');
                                }}
                                required
                            >
                                <option value="">Select bank...</option>
                                {banks.map((bank) => (
                                    <option key={bank.code} value={bank.code}>
                                        {bank.name}
                                    </option>
                                ))}
                            </select>
                        </div>

                        <div className="field">
                            <label htmlFor="b-acct">10-Digit Account Number</label>
                            <div className="row">
                                <input
                                    id="b-acct"
                                    className="input mono"
                                    maxLength={10}
                                    placeholder="0123456789"
                                    value={form.accountNumber}
                                    onChange={(e) => {
                                        setForm({
                                            ...form,
                                            accountNumber: e.target.value.replace(/\D/g, ''),
                                        });
                                        setResolvedName('');
                                    }}
                                    required
                                />
                                <button
                                    type="button"
                                    className="btn btn-secondary btn-sm"
                                    onClick={handleResolveAccount}
                                    disabled={resolving}
                                >
                                    <Search size={14} /> {resolving ? '...' : 'Verify'}
                                </button>
                            </div>
                        </div>
                    </div>

                    {resolvedName && (
                        <AlertBanner tone="success">
                            <span className="row" style={{ gap: 6 }}>
                                <CheckCircle2 size={15} /> Verified Account Name:{' '}
                                <strong>{resolvedName}</strong>
                            </span>
                        </AlertBanner>
                    )}

                    <div className="form-row">
                        <div className="field">
                            <label htmlFor="b-name">Beneficiary Display Name</label>
                            <input
                                id="b-name"
                                className="input"
                                placeholder="e.g. Mum"
                                value={form.name}
                                onChange={(e) => setForm({ ...form, name: e.target.value })}
                                required
                            />
                        </div>
                        <div className="field">
                            <label htmlFor="b-cat">Category</label>
                            <select
                                id="b-cat"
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
                    </div>

                    <div className="field">
                        <label htmlFor="b-narration">Payment Narration (optional)</label>
                        <input
                            id="b-narration"
                            className="input"
                            placeholder="e.g. Monthly family support"
                            value={form.narration}
                            onChange={(e) => setForm({ ...form, narration: e.target.value })}
                        />
                    </div>

                    <div className="row-between" style={{ marginTop: 6 }}>
                        <button type="submit" className="btn btn-primary" disabled={saving}>
                            {saving ? 'Saving...' : 'Save Beneficiary'}
                        </button>
                        <button
                            type="button"
                            className="btn btn-brand"
                            disabled={saving}
                            onClick={(e) => handleSave(e, { createRuleAfter: true })}
                        >
                            Save & Create Split Rule
                        </button>
                    </div>
                </form>
            </Modal>

            {/* Beneficiary Detail Modal */}
            <Modal
                open={detailOpen}
                onClose={() => setDetailOpen(false)}
                title={detail?.name || 'Beneficiary Details'}
                subtitle={detail ? `${detail.category} · ${detail.bankName}` : ''}
                large
            >
                {detailLoading || !detail ? (
                    <LoadingState label="Loading beneficiary..." />
                ) : (
                    <div className="stack-md">
                        <div className="grid-2">
                            <div className="stat-card">
                                <span className="stat-label">Verified Account Name</span>
                                <strong>{detail.accountName}</strong>
                            </div>
                            <div className="stat-card">
                                <span className="stat-label">Bank & Masked Account</span>
                                <strong className="mono">
                                    {detail.bankName} · {detail.maskedAccountNumber}
                                </strong>
                            </div>
                        </div>

                        {detail.narration && (
                            <p style={{ fontSize: 13.5 }}>
                                <strong>Narration:</strong> {detail.narration}
                            </p>
                        )}

                        <div>
                            <h4 style={{ fontSize: 15, marginBottom: 10 }}>Recent Transfers</h4>
                            {!detail.recentTransfers?.length ? (
                                <p className="muted" style={{ fontSize: 13 }}>
                                    No transfers have been sent to this beneficiary yet.
                                </p>
                            ) : (
                                <div className="table-wrap">
                                    <table className="data-table">
                                        <thead>
                                            <tr>
                                                <th>Date</th>
                                                <th>Reference</th>
                                                <th>Amount</th>
                                                <th>Status</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {detail.recentTransfers.map((t) => (
                                                <tr key={t.id}>
                                                    <td>{formatDateTime(t.createdAt)}</td>
                                                    <td className="mono" style={{ fontSize: 12 }}>
                                                        {t.providerReference || '—'}
                                                    </td>
                                                    <td>{formatNaira(t.amountKobo)}</td>
                                                    <td>
                                                        <StatusBadge status={t.status} />
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </div>

                        <div className="row-between" style={{ paddingTop: 6 }}>
                            <button
                                type="button"
                                className="btn btn-danger btn-sm"
                                onClick={() => handleRemove(detail.id)}
                            >
                                <Trash2 size={14} /> Remove Beneficiary
                            </button>
                            <button
                                type="button"
                                className="btn btn-brand btn-sm"
                                onClick={() => {
                                    setDetailOpen(false);
                                    navigate(
                                        `/splits?destinationType=beneficiary&destinationId=${detail.id}`
                                    );
                                }}
                            >
                                {detail.hasSplitRule ? 'Reconfigure Rule' : 'Create Split Rule'}
                            </button>
                        </div>
                    </div>
                )}
            </Modal>
        </div>
    );
}
