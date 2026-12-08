export function formatNaira(amountKobo, { compact = false } = {}) {
    const naira = Number(amountKobo || 0) / 100;
    if (compact && Math.abs(naira) >= 1_000_000) {
        return `₦${(naira / 1_000_000).toFixed(2)}M`;
    }
    return `₦${naira.toLocaleString('en-NG', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    })}`;
}

export function nairaToKobo(nairaInput) {
    const cleaned = String(nairaInput ?? '').replace(/,/g, '').trim();
    if (!cleaned) return null;
    const parsed = Number(cleaned);
    if (!Number.isFinite(parsed) || parsed <= 0) return null;
    return Math.round(parsed * 100);
}

export function koboToNairaInput(amountKobo) {
    if (amountKobo === null || amountKobo === undefined) return '';
    return String(Number(amountKobo) / 100);
}

export function formatDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleString('en-NG', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
    });
}

export function formatDate(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleDateString('en-NG', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
    });
}

export function formatStatusLabel(status) {
    return String(status || 'unknown').replace(/_/g, ' ');
}

export function getStatusTone(status) {
    const s = String(status || '').toLowerCase();
    if (['approved', 'active', 'successful', 'completed', 'confirmed', 'verified'].includes(s)) {
        return 'success';
    }
    if (['pending', 'processing', 'in_progress', 'pending_review', 'partially_completed', 'paused'].includes(s)) {
        return 'warning';
    }
    if (['failed', 'rejected', 'action_required', 'uncertain', 'reversed', 'skipped_insufficient_funds'].includes(s)) {
        return 'danger';
    }
    if (['draft', 'not_started'].includes(s)) {
        return 'neutral';
    }
    return 'info';
}

export function formatTxType(txType) {
    const map = {
        salary_inflow: 'Salary Received',
        wallet_allocation: 'Wallet Allocation',
        beneficiary_transfer: 'Beneficiary Transfer',
        wallet_to_salary: 'Wallet → Salary',
        reversal: 'Reversal',
        fee: 'Fee',
    };
    return map[txType] || formatStatusLabel(txType);
}

export async function copyToClipboard(text) {
    if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(String(text));
        return true;
    }
    const el = document.createElement('textarea');
    el.value = String(text);
    document.body.appendChild(el);
    el.select();
    document.execCommand('copy');
    document.body.removeChild(el);
    return true;
}
