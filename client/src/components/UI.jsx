import { X, AlertCircle, CheckCircle2, Info, AlertTriangle } from 'lucide-react';
import { formatStatusLabel, getStatusTone } from '../utils/format.js';

export function StatusBadge({ status, label }) {
    const tone = getStatusTone(status);
    return <span className={`badge badge-${tone}`}>{label || formatStatusLabel(status)}</span>;
}

export function AlertBanner({ tone = 'info', title, children, action }) {
    const Icon =
        tone === 'danger'
            ? AlertCircle
            : tone === 'success'
              ? CheckCircle2
              : tone === 'warning'
                ? AlertTriangle
                : Info;

    return (
        <div className={`alert alert-${tone}`} role="alert">
            <div className="row" style={{ alignItems: 'flex-start' }}>
                <Icon size={18} style={{ flexShrink: 0, marginTop: 2 }} />
                <div className="stack-sm" style={{ gap: 2 }}>
                    {title && <strong style={{ fontSize: 14 }}>{title}</strong>}
                    <div>{children}</div>
                </div>
            </div>
            {action && <div style={{ flexShrink: 0 }}>{action}</div>}
        </div>
    );
}

export function Modal({ open, onClose, title, subtitle, large = false, children }) {
    if (!open) return null;

    return (
        <div
            className="modal-backdrop"
            onClick={(e) => {
                if (e.target === e.currentTarget) onClose?.();
            }}
        >
            <div className={`modal-card ${large ? 'modal-card-lg' : ''}`} role="dialog" aria-modal="true">
                <div className="modal-header">
                    <div>
                        <h3 style={{ fontSize: 19 }}>{title}</h3>
                        {subtitle && (
                            <p className="muted" style={{ fontSize: 13, marginTop: 3 }}>
                                {subtitle}
                            </p>
                        )}
                    </div>
                    <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={onClose}
                        aria-label="Close modal"
                    >
                        <X size={18} />
                    </button>
                </div>
                {children}
            </div>
        </div>
    );
}

export function EmptyState({ icon: Icon, title, description, action }) {
    return (
        <div className="empty-state">
            {Icon && (
                <div
                    style={{
                        width: 48,
                        height: 48,
                        borderRadius: 14,
                        background: 'var(--bg-subtle)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: 'var(--ink-secondary)',
                    }}
                >
                    <Icon size={22} />
                </div>
            )}
            <h4 style={{ fontSize: 16 }}>{title}</h4>
            {description && (
                <p style={{ maxWidth: 380, fontSize: 13.5, color: 'var(--ink-muted)' }}>
                    {description}
                </p>
            )}
            {action && <div style={{ marginTop: 8 }}>{action}</div>}
        </div>
    );
}

export function LoadingState({ label = 'Loading...' }) {
    return (
        <div className="empty-state" style={{ padding: 48 }}>
            <div
                style={{
                    width: 28,
                    height: 28,
                    border: '3px solid var(--border-default)',
                    borderTopColor: 'var(--brand-primary)',
                    borderRadius: '50%',
                    animation: 'spin 0.7s linear infinite',
                }}
            />
            <span style={{ fontSize: 13.5 }}>{label}</span>
            <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
        </div>
    );
}
