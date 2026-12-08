import { useState, useEffect, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
    Plus,
    Play,
    Pause,
    RotateCcw,
    Trash2,
    Pencil,
    Split,
    History,
    RefreshCw,
} from 'lucide-react';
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

export function SplitsPage() {
    const [searchParams, setSearchParams] = useSearchParams();
    const { user } = useAuth();
    const [activeTab, setActiveTab] = useState('rules');
    const [statusFilter, setStatusFilter] = useState('all');

    const [rules, setRules] = useState([]);
    const [ruleSummary, setRuleSummary] = useState(null);
    const [executions, setExecutions] = useState([]);
    const [wallets, setWallets] = useState([]);
    const [beneficiaries, setBeneficiaries] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [toast, setToast] = useState('');

    // Rule builder modal
    const [ruleModalOpen, setRuleModalOpen] = useState(false);
    const [editingRule, setEditingRule] = useState(null);
    const [reviewStep, setReviewStep] = useState(false);
    const [savingRule, setSavingRule] = useState(false);
    const [form, setForm] = useState({
        name: '',
        destinationType: 'wallet',
        destinationId: '',
        ruleType: 'percentage',
        fixedAmountNaira: '',
        percentage: '10',
        priority: '1',
        status: 'active',
    });

    // Run Now modal
    const [runModalOpen, setRunModalOpen] = useState(false);
    const [preview, setPreview] = useState(null);
    const [previewLoading, setPreviewLoading] = useState(false);
    const [running, setRunning] = useState(false);

    // Execution detail modal
    const [execModalOpen, setExecModalOpen] = useState(false);
    const [execDetail, setExecDetail] = useState(null);
    const [execLoading, setExecLoading] = useState(false);
    const [transferBusyId, setTransferBusyId] = useState(null);

    const loadAll = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            const [rulesRes, execsRes, walletsRes, bensRes] = await Promise.all([
                apiFetch(`/split-rules?status=${statusFilter}`),
                apiFetch('/splits?limit=30'),
                apiFetch('/wallets'),
                apiFetch('/beneficiaries'),
            ]);
            setRules(rulesRes.data.rules || []);
            setRuleSummary(rulesRes.data.summary || null);
            setExecutions(execsRes.data.executions || []);
            setWallets(walletsRes.data.wallets || []);
            setBeneficiaries(bensRes.data.beneficiaries || []);
        } catch (err) {
            setError(err.message || 'Could not load split rules and history.');
        } finally {
            setLoading(false);
        }
    }, [statusFilter]);

    useEffect(() => {
        loadAll();
    }, [loadAll]);

    // Handle preselection query params from Wallet or Beneficiary detail pages
    useEffect(() => {
        if (loading) return;
        const destType = searchParams.get('destinationType');
        const destId = searchParams.get('destinationId');
        if (!destType || !destId) return;

        const existing = rules.find(
            (r) => r.destinationType === destType && r.destinationId === destId
        );
        if (existing) {
            openEditRuleModal(existing);
        } else {
            setEditingRule(null);
            setReviewStep(false);
            setForm({
                name: '',
                destinationType: destType,
                destinationId: destId,
                ruleType: 'percentage',
                fixedAmountNaira: '',
                percentage: '10',
                priority: '1',
                status: user?.kycStatus === 'approved' ? 'active' : 'draft',
            });
            setRuleModalOpen(true);
        }
        setSearchParams({}, { replace: true });
    }, [loading, searchParams, rules, user?.kycStatus, setSearchParams]);

    function openCreateRuleModal() {
        const defaultType = wallets.length > 0 ? 'wallet' : 'beneficiary';
        const defaultId =
            defaultType === 'wallet' ? wallets[0]?.id || '' : beneficiaries[0]?.id || '';
        setEditingRule(null);
        setReviewStep(false);
        setError('');
        setForm({
            name: '',
            destinationType: defaultType,
            destinationId: defaultId,
            ruleType: 'percentage',
            fixedAmountNaira: '',
            percentage: '10',
            priority: '1',
            status: user?.kycStatus === 'approved' ? 'active' : 'draft',
        });
        setRuleModalOpen(true);
    }

    function openEditRuleModal(rule) {
        setEditingRule(rule);
        setReviewStep(false);
        setError('');
        setForm({
            name: rule.name,
            destinationType: rule.destinationType,
            destinationId: rule.destinationId,
            ruleType: rule.ruleType,
            fixedAmountNaira: rule.fixedAmountKobo ? koboToNairaInput(rule.fixedAmountKobo) : '',
            percentage: rule.percentage ? String(rule.percentage) : '',
            priority: String(rule.priority),
            status: rule.status,
        });
        setRuleModalOpen(true);
    }

    async function handleSaveRule(desiredStatus) {
        setError('');
        setToast('');

        const fixedAmountKobo =
            form.ruleType === 'fixed' ? nairaToKobo(form.fixedAmountNaira) : null;
        const percentage = form.ruleType === 'percentage' ? Number(form.percentage) : null;

        if (form.ruleType === 'fixed' && !fixedAmountKobo) {
            setError('Enter a positive fixed amount in Naira.');
            return;
        }
        if (
            form.ruleType === 'percentage' &&
            (!Number.isFinite(percentage) || percentage <= 0 || percentage > 100)
        ) {
            setError('Enter a percentage between 0.01 and 100.');
            return;
        }

        setSavingRule(true);
        try {
            if (editingRule) {
                await apiFetch(`/split-rules/${editingRule.id}`, {
                    method: 'PATCH',
                    body: {
                        name: form.name.trim(),
                        ruleType: form.ruleType,
                        fixedAmountKobo,
                        percentage,
                        priority: Number(form.priority),
                        status: desiredStatus || form.status,
                    },
                });
                setToast('Split rule updated.');
            } else {
                await apiFetch('/split-rules', {
                    method: 'POST',
                    body: {
                        name: form.name.trim(),
                        destinationType: form.destinationType,
                        destinationId: form.destinationId,
                        ruleType: form.ruleType,
                        fixedAmountKobo,
                        percentage,
                        priority: Number(form.priority),
                        status: desiredStatus,
                    },
                });
                setToast(
                    desiredStatus === 'active'
                        ? 'Split rule created and activated.'
                        : 'Split rule saved as draft.'
                );
            }
            setRuleModalOpen(false);
            await loadAll();
        } catch (err) {
            setError(err.message || 'Could not save split rule.');
        } finally {
            setSavingRule(false);
        }
    }

    async function handleRuleTransition(ruleId, action) {
        setError('');
        setToast('');
        try {
            const res = await apiFetch(`/split-rules/${ruleId}/${action}`, { method: 'POST' });
            setToast(res.message || 'Rule updated.');
            await loadAll();
        } catch (err) {
            setError(err.message || `Could not ${action} rule.`);
        }
    }

    async function handleDeleteRule(ruleId) {
        if (!window.confirm('Delete this split rule? Historical execution records stay intact.')) {
            return;
        }
        setError('');
        try {
            await apiFetch(`/split-rules/${ruleId}`, { method: 'DELETE' });
            setToast('Split rule deleted.');
            await loadAll();
        } catch (err) {
            setError(err.message || 'Could not delete rule.');
        }
    }

    async function openRunNow() {
        setRunModalOpen(true);
        setPreview(null);
        setError('');
        setPreviewLoading(true);
        try {
            const res = await apiFetch('/splits/preview');
            setPreview(res.data);
        } catch (err) {
            setError(err.message || 'Could not preview split.');
        } finally {
            setPreviewLoading(false);
        }
    }

    async function confirmRunNow() {
        setRunning(true);
        setError('');
        try {
            const res = await apiFetch('/splits/run', {
                method: 'POST',
                headers: { 'Idempotency-Key': `splits_run_${Date.now()}` },
            });
            setRunModalOpen(false);
            setToast(res.message || 'Manual split executed.');
            setActiveTab('history');
            await loadAll();
            if (res.data?.execution?.id) {
                openExecutionDetail(res.data.execution.id);
            }
        } catch (err) {
            setError(err.message || 'Split execution failed.');
        } finally {
            setRunning(false);
        }
    }

    async function openExecutionDetail(execId) {
        setExecModalOpen(true);
        setExecLoading(true);
        setError('');
        try {
            const res = await apiFetch(`/splits/${execId}`);
            setExecDetail(res.data.execution);
        } catch (err) {
            setError(err.message || 'Could not load split breakdown.');
        } finally {
            setExecLoading(false);
        }
    }

    async function handleTransferAction(transferId, action) {
        setTransferBusyId(transferId);
        setError('');
        setToast('');
        try {
            const res = await apiFetch(`/splits/transfers/${transferId}/${action}`, {
                method: 'POST',
            });
            setToast(res.message || `Transfer ${action} completed.`);
            if (execDetail?.id) {
                await openExecutionDetail(execDetail.id);
            }
            await loadAll();
        } catch (err) {
            setError(err.message || `Transfer ${action} failed.`);
        } finally {
            setTransferBusyId(null);
        }
    }

    const destinationOptions = form.destinationType === 'wallet' ? wallets : beneficiaries;
    const selectedDestObj = destinationOptions.find((d) => d.id === form.destinationId);

    return (
        <div className="stack-md" style={{ gap: 20 }}>
            <div className="row-between">
                <div>
                    <h1 style={{ fontSize: 26 }}>Splits & Rules</h1>
                    <p className="muted" style={{ fontSize: 14, marginTop: 2 }}>
                        Priority 1 runs first. Percentages always compute from your original salary
                        amount.
                    </p>
                </div>

                <div className="row">
                    <button type="button" className="btn btn-secondary" onClick={openRunNow}>
                        <Play size={15} /> Preview & Run Now
                    </button>
                    <button type="button" className="btn btn-primary" onClick={openCreateRuleModal}>
                        <Plus size={16} /> New Split Rule
                    </button>
                </div>
            </div>

            {toast && <AlertBanner tone="success">{toast}</AlertBanner>}
            {error && <AlertBanner tone="danger">{error}</AlertBanner>}

            <div className="row-between">
                <div className="tabs">
                    <button
                        type="button"
                        className={`tab-btn ${activeTab === 'rules' ? 'active' : ''}`}
                        onClick={() => setActiveTab('rules')}
                    >
                        <Split size={14} style={{ marginRight: 6, verticalAlign: -2 }} />
                        Split Rules ({ruleSummary?.totalCount ?? rules.length})
                    </button>
                    <button
                        type="button"
                        className={`tab-btn ${activeTab === 'history' ? 'active' : ''}`}
                        onClick={() => setActiveTab('history')}
                    >
                        <History size={14} style={{ marginRight: 6, verticalAlign: -2 }} />
                        Split History ({executions.length})
                    </button>
                </div>

                {activeTab === 'rules' && (
                    <select
                        className="select"
                        style={{ width: 'auto' }}
                        value={statusFilter}
                        onChange={(e) => setStatusFilter(e.target.value)}
                    >
                        <option value="all">All statuses</option>
                        <option value="active">Active</option>
                        <option value="paused">Paused</option>
                        <option value="draft">Draft</option>
                    </select>
                )}
            </div>

            {ruleSummary && activeTab === 'rules' && ruleSummary.totalActivePercentage > 100 && (
                <AlertBanner tone="warning">
                    Your active percentage rules total{' '}
                    <strong>{ruleSummary.totalActivePercentage}%</strong>. Lower-priority rules
                    that exceed remaining funds will be skipped automatically rather than partially
                    filled.
                </AlertBanner>
            )}

            {loading ? (
                <LoadingState label="Loading splits..." />
            ) : activeTab === 'rules' ? (
                rules.length === 0 ? (
                    <div className="card">
                        <EmptyState
                            icon={Split}
                            title="No split rules configured"
                            description="Create your first rule to automatically distribute incoming salary to a wallet or beneficiary."
                            action={
                                <button
                                    type="button"
                                    className="btn btn-primary"
                                    onClick={openCreateRuleModal}
                                >
                                    <Plus size={16} /> Create Split Rule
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
                                        <th>Priority</th>
                                        <th>Rule Name</th>
                                        <th>Destination</th>
                                        <th>Allocation</th>
                                        <th>Status</th>
                                        <th>Actions</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {rules.map((r) => (
                                        <tr key={r.id}>
                                            <td>
                                                <span className="badge badge-info">P{r.priority}</span>
                                            </td>
                                            <td>
                                                <strong>{r.name}</strong>
                                            </td>
                                            <td>
                                                <div>{r.destination?.name}</div>
                                                <div className="muted" style={{ fontSize: 12 }}>
                                                    {r.destinationType === 'wallet'
                                                        ? `Wallet · ${r.destination?.category}`
                                                        : `Beneficiary · ${r.destination?.bankName} (${r.destination?.maskedAccountNumber})`}
                                                </div>
                                            </td>
                                            <td>
                                                <strong>
                                                    {r.ruleType === 'percentage'
                                                        ? `${r.percentage}% of salary`
                                                        : formatNaira(r.fixedAmountKobo)}
                                                </strong>
                                            </td>
                                            <td>
                                                <StatusBadge status={r.status} />
                                            </td>
                                            <td>
                                                <div className="row" style={{ gap: 6 }}>
                                                    <button
                                                        type="button"
                                                        className="btn btn-ghost btn-sm"
                                                        onClick={() => openEditRuleModal(r)}
                                                        title="Edit rule"
                                                    >
                                                        <Pencil size={14} />
                                                    </button>
                                                    {r.status === 'active' ? (
                                                        <button
                                                            type="button"
                                                            className="btn btn-secondary btn-sm"
                                                            onClick={() =>
                                                                handleRuleTransition(r.id, 'pause')
                                                            }
                                                        >
                                                            <Pause size={13} /> Pause
                                                        </button>
                                                    ) : (
                                                        <button
                                                            type="button"
                                                            className="btn btn-brand btn-sm"
                                                            onClick={() =>
                                                                handleRuleTransition(
                                                                    r.id,
                                                                    r.status === 'draft'
                                                                        ? 'activate'
                                                                        : 'resume'
                                                                )
                                                            }
                                                        >
                                                            <RotateCcw size={13} />{' '}
                                                            {r.status === 'draft'
                                                                ? 'Activate'
                                                                : 'Resume'}
                                                        </button>
                                                    )}
                                                    <button
                                                        type="button"
                                                        className="btn btn-danger btn-sm"
                                                        onClick={() => handleDeleteRule(r.id)}
                                                        title="Delete rule"
                                                    >
                                                        <Trash2 size={14} />
                                                    </button>
                                                </div>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>
                )
            ) : executions.length === 0 ? (
                <div className="card">
                    <EmptyState
                        icon={History}
                        title="No split executions yet"
                        description="Once salary arrives (or you trigger Run Now), every execution and rule-by-rule breakdown is recorded here."
                    />
                </div>
            ) : (
                <div className="card">
                    <div className="table-wrap">
                        <table className="data-table">
                            <thead>
                                <tr>
                                    <th>Date</th>
                                    <th>Trigger</th>
                                    <th>Salary Base</th>
                                    <th>Wallets</th>
                                    <th>Beneficiaries</th>
                                    <th>Remaining</th>
                                    <th>Status</th>
                                </tr>
                            </thead>
                            <tbody>
                                {executions.map((ex) => (
                                    <tr
                                        key={ex.id}
                                        className="clickable"
                                        onClick={() => openExecutionDetail(ex.id)}
                                    >
                                        <td>{formatDateTime(ex.createdAt)}</td>
                                        <td style={{ textTransform: 'capitalize' }}>
                                            {ex.triggerType}
                                        </td>
                                        <td>
                                            <strong>{formatNaira(ex.baseAmountKobo)}</strong>
                                        </td>
                                        <td>{formatNaira(ex.allocatedWalletsKobo)}</td>
                                        <td>{formatNaira(ex.allocatedBeneficiariesKobo)}</td>
                                        <td>{formatNaira(ex.remainingKobo)}</td>
                                        <td>
                                            <StatusBadge status={ex.status} />
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {/* Split Rule Builder Modal */}
            <Modal
                open={ruleModalOpen}
                onClose={() => !savingRule && setRuleModalOpen(false)}
                title={editingRule ? 'Reconfigure Split Rule' : 'Create Split Rule'}
                subtitle={
                    reviewStep
                        ? 'Review your instruction carefully before confirming.'
                        : 'Each wallet or beneficiary can have at most one active split rule.'
                }
            >
                {!reviewStep ? (
                    <form
                        className="form-stack"
                        onSubmit={(e) => {
                            e.preventDefault();
                            setReviewStep(true);
                        }}
                    >
                        <div className="field">
                            <label htmlFor="sr-name">Rule Name</label>
                            <input
                                id="sr-name"
                                className="input"
                                placeholder="e.g. Monthly Rent Allocation"
                                value={form.name}
                                onChange={(e) => setForm({ ...form, name: e.target.value })}
                                required
                            />
                        </div>

                        {!editingRule && (
                            <div className="form-row">
                                <div className="field">
                                    <label htmlFor="sr-dtype">Destination Type</label>
                                    <select
                                        id="sr-dtype"
                                        className="select"
                                        value={form.destinationType}
                                        onChange={(e) => {
                                            const nextType = e.target.value;
                                            const opts =
                                                nextType === 'wallet' ? wallets : beneficiaries;
                                            setForm({
                                                ...form,
                                                destinationType: nextType,
                                                destinationId: opts[0]?.id || '',
                                            });
                                        }}
                                    >
                                        <option value="wallet">Wallet</option>
                                        <option value="beneficiary">Beneficiary</option>
                                    </select>
                                </div>
                                <div className="field">
                                    <label htmlFor="sr-dest">Destination</label>
                                    <select
                                        id="sr-dest"
                                        className="select"
                                        value={form.destinationId}
                                        onChange={(e) =>
                                            setForm({ ...form, destinationId: e.target.value })
                                        }
                                        required
                                    >
                                        <option value="">Select destination...</option>
                                        {destinationOptions.map((d) => (
                                            <option key={d.id} value={d.id}>
                                                {d.name} ({d.category})
                                            </option>
                                        ))}
                                    </select>
                                </div>
                            </div>
                        )}

                        <div className="form-row">
                            <div className="field">
                                <label htmlFor="sr-rtype">Allocation Method</label>
                                <select
                                    id="sr-rtype"
                                    className="select"
                                    value={form.ruleType}
                                    onChange={(e) => setForm({ ...form, ruleType: e.target.value })}
                                >
                                    <option value="percentage">Percentage of salary (%)</option>
                                    <option value="fixed">Fixed amount (NGN)</option>
                                </select>
                            </div>

                            {form.ruleType === 'percentage' ? (
                                <div className="field">
                                    <label htmlFor="sr-pct">Percentage (0.01 – 100)</label>
                                    <input
                                        id="sr-pct"
                                        type="number"
                                        min="0.01"
                                        max="100"
                                        step="0.01"
                                        className="input"
                                        value={form.percentage}
                                        onChange={(e) =>
                                            setForm({ ...form, percentage: e.target.value })
                                        }
                                        required
                                    />
                                </div>
                            ) : (
                                <div className="field">
                                    <label htmlFor="sr-fixed">Fixed Amount (NGN)</label>
                                    <input
                                        id="sr-fixed"
                                        type="number"
                                        min="1"
                                        step="0.01"
                                        className="input"
                                        placeholder="e.g. 100000"
                                        value={form.fixedAmountNaira}
                                        onChange={(e) =>
                                            setForm({ ...form, fixedAmountNaira: e.target.value })
                                        }
                                        required
                                    />
                                </div>
                            )}
                        </div>

                        <div className="field">
                            <label htmlFor="sr-priority">
                                Execution Priority (1 = Highest, 10 = Lowest)
                            </label>
                            <select
                                id="sr-priority"
                                className="select"
                                value={form.priority}
                                onChange={(e) => setForm({ ...form, priority: e.target.value })}
                            >
                                {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((p) => (
                                    <option key={p} value={p}>
                                        Priority {p} {p === 1 ? '(Highest)' : p === 10 ? '(Lowest)' : ''}
                                    </option>
                                ))}
                            </select>
                        </div>

                        <div className="row-between" style={{ marginTop: 8 }}>
                            <button
                                type="button"
                                className="btn btn-secondary"
                                onClick={() => setRuleModalOpen(false)}
                            >
                                Cancel
                            </button>
                            <button type="submit" className="btn btn-primary">
                                Review Rule →
                            </button>
                        </div>
                    </form>
                ) : (
                    <div className="stack-md">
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
                                <span className="muted">Rule Name</span>
                                <strong>{form.name}</strong>
                            </div>
                            <div className="row-between">
                                <span className="muted">Destination</span>
                                <strong>
                                    {editingRule
                                        ? editingRule.destination?.name
                                        : selectedDestObj?.name || form.destinationId}{' '}
                                    ({form.destinationType})
                                </strong>
                            </div>
                            <div className="row-between">
                                <span className="muted">Allocation</span>
                                <strong>
                                    {form.ruleType === 'percentage'
                                        ? `${form.percentage}% of original salary`
                                        : formatNaira(nairaToKobo(form.fixedAmountNaira) || 0)}
                                </strong>
                            </div>
                            <div className="row-between">
                                <span className="muted">Priority</span>
                                <strong>Priority {form.priority}</strong>
                            </div>
                        </div>

                        {user?.kycStatus !== 'approved' && (
                            <AlertBanner tone="warning">
                                Your KYC is not yet approved. You can save this rule as a{' '}
                                <strong>Draft</strong> now and activate it once verified.
                            </AlertBanner>
                        )}

                        <div className="row-between">
                            <button
                                type="button"
                                className="btn btn-secondary"
                                onClick={() => setReviewStep(false)}
                                disabled={savingRule}
                            >
                                ← Edit
                            </button>
                            <div className="row">
                                <button
                                    type="button"
                                    className="btn btn-secondary"
                                    disabled={savingRule}
                                    onClick={() => handleSaveRule('draft')}
                                >
                                    Save Draft
                                </button>
                                {user?.kycStatus === 'approved' && (
                                    <button
                                        type="button"
                                        className="btn btn-brand"
                                        disabled={savingRule}
                                        onClick={() => handleSaveRule('active')}
                                    >
                                        {savingRule ? 'Saving...' : 'Confirm & Activate'}
                                    </button>
                                )}
                            </div>
                        </div>
                    </div>
                )}
            </Modal>

            {/* Run Now Preview Modal */}
            <Modal
                open={runModalOpen}
                onClose={() => !running && setRunModalOpen(false)}
                title="Preview Manual Split (Run Now)"
                subtitle="Evaluates active rules against your current unallocated salary balance."
                large
            >
                {previewLoading ? (
                    <LoadingState label="Calculating preview..." />
                ) : preview ? (
                    <div className="stack-md">
                        <div className="grid-3">
                            <div className="stat-card">
                                <span className="stat-label">Available Salary</span>
                                <strong>{formatNaira(preview.availableSalaryBalanceKobo)}</strong>
                            </div>
                            <div className="stat-card">
                                <span className="stat-label">Projected Allocated</span>
                                <strong>{formatNaira(preview.projectedTotalAllocatedKobo)}</strong>
                            </div>
                            <div className="stat-card">
                                <span className="stat-label">Projected Remainder</span>
                                <strong>{formatNaira(preview.projectedRemainingKobo)}</strong>
                            </div>
                        </div>

                        {!preview.canRunNow && (
                            <AlertBanner tone="warning">
                                Run Now is unavailable: ensure your KYC is approved, you have an
                                active salary account with positive available balance, and at least
                                one active rule.
                            </AlertBanner>
                        )}

                        <div className="table-wrap">
                            <table className="data-table">
                                <thead>
                                    <tr>
                                        <th>Priority</th>
                                        <th>Rule</th>
                                        <th>Destination</th>
                                        <th>Requested</th>
                                        <th>Outcome</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {preview.items.map((item) => (
                                        <tr key={item.splitRuleId}>
                                            <td>P{item.priority}</td>
                                            <td>{item.ruleName}</td>
                                            <td>{item.destinationLabel}</td>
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
                                                            : 'Will skip'
                                                    }
                                                />
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>

                        <div className="row-between">
                            <button
                                type="button"
                                className="btn btn-secondary"
                                onClick={() => setRunModalOpen(false)}
                                disabled={running}
                            >
                                Close
                            </button>
                            <button
                                type="button"
                                className="btn btn-brand"
                                disabled={!preview.canRunNow || running}
                                onClick={confirmRunNow}
                            >
                                <Play size={15} /> {running ? 'Running...' : 'Confirm & Run Split'}
                            </button>
                        </div>
                    </div>
                ) : null}
            </Modal>

            {/* Execution Breakdown Modal */}
            <Modal
                open={execModalOpen}
                onClose={() => setExecModalOpen(false)}
                title="Split Execution Breakdown"
                subtitle={
                    execDetail
                        ? `${execDetail.triggerType.toUpperCase()} · ${formatDateTime(execDetail.createdAt)}`
                        : ''
                }
                large
            >
                {execLoading || !execDetail ? (
                    <LoadingState label="Loading execution breakdown..." />
                ) : (
                    <div className="stack-md">
                        <div className="row-between">
                            <StatusBadge status={execDetail.status} />
                            <span className="muted" style={{ fontSize: 13 }}>
                                Base: <strong>{formatNaira(execDetail.baseAmountKobo)}</strong> ·
                                Wallets:{' '}
                                <strong>{formatNaira(execDetail.allocatedWalletsKobo)}</strong> ·
                                Beneficiaries:{' '}
                                <strong>{formatNaira(execDetail.allocatedBeneficiariesKobo)}</strong>{' '}
                                · Remaining:{' '}
                                <strong>{formatNaira(execDetail.remainingKobo)}</strong>
                            </span>
                        </div>

                        <div className="table-wrap">
                            <table className="data-table">
                                <thead>
                                    <tr>
                                        <th>Priority</th>
                                        <th>Rule & Destination</th>
                                        <th>Requested</th>
                                        <th>Allocated</th>
                                        <th>Status & Notes</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {execDetail.items.map((item) => (
                                        <tr key={item.id}>
                                            <td>P{item.priority}</td>
                                            <td>
                                                <strong>{item.ruleName}</strong>
                                                <div className="muted" style={{ fontSize: 12 }}>
                                                    {item.destinationLabel} ({item.destinationType})
                                                </div>
                                            </td>
                                            <td>{formatNaira(item.requestedAmountKobo)}</td>
                                            <td>
                                                <strong>{formatNaira(item.actualAmountKobo)}</strong>
                                            </td>
                                            <td>
                                                <div className="stack-sm" style={{ gap: 5 }}>
                                                    <StatusBadge status={item.status} />
                                                    {item.skipOrFailureReason && (
                                                        <span
                                                            className="muted"
                                                            style={{ fontSize: 12 }}
                                                        >
                                                            {item.skipOrFailureReason}
                                                        </span>
                                                    )}
                                                    {item.transfer &&
                                                        ['pending', 'processing', 'uncertain'].includes(
                                                            item.transfer.status
                                                        ) && (
                                                            <button
                                                                type="button"
                                                                className="btn btn-secondary btn-sm"
                                                                disabled={
                                                                    transferBusyId ===
                                                                    item.transfer.id
                                                                }
                                                                onClick={() =>
                                                                    handleTransferAction(
                                                                        item.transfer.id,
                                                                        'reconcile'
                                                                    )
                                                                }
                                                            >
                                                                <RefreshCw size={12} /> Reconcile
                                                            </button>
                                                        )}
                                                    {item.transfer &&
                                                        item.transfer.status === 'failed' && (
                                                            <button
                                                                type="button"
                                                                className="btn btn-brand btn-sm"
                                                                disabled={
                                                                    transferBusyId ===
                                                                    item.transfer.id
                                                                }
                                                                onClick={() =>
                                                                    handleTransferAction(
                                                                        item.transfer.id,
                                                                        'retry'
                                                                    )
                                                                }
                                                            >
                                                                <RotateCcw size={12} /> Safe Retry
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
            </Modal>
        </div>
    );
}
