import { ShieldCheck, Split, Wallet } from 'lucide-react';

export function AuthLayout({ title, subtitle, children }) {
    return (
        <div className="auth-shell">
            <aside className="auth-brand-panel">
                <div className="row" style={{ gap: 10 }}>
                    <span className="brand-mark">PS</span>
                    <span className="brand-name" style={{ color: '#fff' }}>
                        PaySplit
                    </span>
                </div>

                <div>
                    <h1>Put every payday on autopilot.</h1>
                    <p>
                        Receive your salary into a dedicated PaySplit collection account and route
                        every naira across savings wallets and external beneficiaries in priority
                        order — backed by a double-entry ledger.
                    </p>

                    <div className="auth-feature-list">
                        <div className="auth-feature-item">
                            <Split size={20} color="#33a7f5" style={{ flexShrink: 0, marginTop: 2 }} />
                            <div>
                                <strong style={{ display: 'block', fontSize: 14 }}>
                                    Priority-Ordered Rules
                                </strong>
                                <span style={{ fontSize: 13, color: 'rgba(255,255,255,0.68)' }}>
                                    Combine fixed amounts and percentages with full-or-skip balance
                                    protection.
                                </span>
                            </div>
                        </div>
                        <div className="auth-feature-item">
                            <Wallet size={20} color="#33a7f5" style={{ flexShrink: 0, marginTop: 2 }} />
                            <div>
                                <strong style={{ display: 'block', fontSize: 14 }}>
                                    Purpose-Based Wallets & Beneficiaries
                                </strong>
                                <span style={{ fontSize: 13, color: 'rgba(255,255,255,0.68)' }}>
                                    Track savings targets and send verified bank transfers
                                    automatically.
                                </span>
                            </div>
                        </div>
                        <div className="auth-feature-item">
                            <ShieldCheck
                                size={20}
                                color="#33a7f5"
                                style={{ flexShrink: 0, marginTop: 2 }}
                            />
                            <div>
                                <strong style={{ display: 'block', fontSize: 14 }}>
                                    Verified, Auditable & Idempotent
                                </strong>
                                <span style={{ fontSize: 13, color: 'rgba(255,255,255,0.68)' }}>
                                    Real Dojah KYC, Paystack sandbox accounts, receipts, and PDF/CSV
                                    statements.
                                </span>
                            </div>
                        </div>
                    </div>
                </div>

                <div style={{ fontSize: 12.5, color: 'rgba(255,255,255,0.5)' }}>
                    PaySplit Sandbox Environment · Built for reliable salary automation
                </div>
            </aside>

            <main className="auth-form-panel">
                <div className="auth-card">
                    <div style={{ marginBottom: 24 }}>
                        <h2 style={{ fontSize: 24 }}>{title}</h2>
                        {subtitle && (
                            <p className="muted" style={{ fontSize: 14, marginTop: 6 }}>
                                {subtitle}
                            </p>
                        )}
                    </div>
                    {children}
                </div>
            </main>
        </div>
    );
}
