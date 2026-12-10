import { useState, useMemo } from 'react';
import { Link } from 'react-router-dom';
import {
    ArrowRight,
    CheckCircle2,
    Landmark,
    ReceiptText,
    ShieldCheck,
    Split,
    Wallet,
    Zap,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { formatNaira } from '../utils/format.js';

const DEMO_RULES = [
    {
        id: 'r1',
        priority: 1,
        name: 'Emergency Fund',
        destinationType: 'Wallet',
        ruleType: 'percentage',
        percentage: 10,
    },
    {
        id: 'r2',
        priority: 2,
        name: 'Mum — Family Support',
        destinationType: 'Beneficiary',
        ruleType: 'fixed',
        fixedAmountKobo: 10_000_000, // ₦100,000
    },
    {
        id: 'r3',
        priority: 3,
        name: 'Rent Vault',
        destinationType: 'Wallet',
        ruleType: 'fixed',
        fixedAmountKobo: 20_000_000, // ₦200,000
    },
    {
        id: 'r4',
        priority: 4,
        name: 'Brother — Monthly Stipend',
        destinationType: 'Beneficiary',
        ruleType: 'fixed',
        fixedAmountKobo: 5_000_000, // ₦50,000
    },
];

function simulatePrioritySplit(salaryNaira) {
    const baseKobo = Math.round(salaryNaira * 100);
    let remaining = baseKobo;
    let walletsKobo = 0;
    let beneficiariesKobo = 0;

    const items = DEMO_RULES.map((rule) => {
        const requestedKobo =
            rule.ruleType === 'fixed'
                ? rule.fixedAmountKobo
                : Math.floor((baseKobo * Math.round(rule.percentage * 100)) / 10_000);

        if (remaining >= requestedKobo) {
            remaining -= requestedKobo;
            if (rule.destinationType === 'Wallet') {
                walletsKobo += requestedKobo;
            } else {
                beneficiariesKobo += requestedKobo;
            }
            return { ...rule, requestedKobo, allocatedKobo: requestedKobo, status: 'executed' };
        }

        return { ...rule, requestedKobo, allocatedKobo: 0, status: 'skipped' };
    });

    const allSucceeded = items.every((i) => i.status === 'executed');
    const someSucceeded = items.some((i) => i.status === 'executed');
    const overallStatus = allSucceeded
        ? 'Successful'
        : someSucceeded
          ? 'Partially Completed'
          : 'Failed';

    return { baseKobo, items, walletsKobo, beneficiariesKobo, remainingKobo: remaining, overallStatus };
}

export function LandingPage() {
    const { isAuthenticated, user } = useAuth();
    const [salaryNaira, setSalaryNaira] = useState(600_000);

    const simulation = useMemo(() => simulatePrioritySplit(salaryNaira), [salaryNaira]);

    const dashboardPath = user?.role === 'admin' ? '/admin' : '/dashboard';

    return (
        <div style={{ minHeight: '100vh', background: 'var(--bg-canvas)' }}>
            {/* Sticky Navigation */}
            <header className="landing-nav">
                <div className="landing-container landing-nav-inner">
                    <Link to="/" className="row" style={{ gap: 10 }}>
                        <span className="brand-mark">PS</span>
                        <span className="brand-name">PaySplit</span>
                    </Link>

                    <nav className="landing-links" aria-label="Landing navigation">
                        <a href="#simulator">Live Simulator</a>
                        <a href="#how-it-works">How It Works</a>
                        <a href="#features">Security & Ledger</a>
                    </nav>

                    <div className="row" style={{ gap: 10 }}>
                        {isAuthenticated ? (
                            <Link to={dashboardPath} className="btn btn-primary btn-sm">
                                Open {user?.role === 'admin' ? 'Admin Console' : 'Dashboard'}{' '}
                                <ArrowRight size={14} />
                            </Link>
                        ) : (
                            <>
                                <Link to="/login" className="btn btn-ghost btn-sm">
                                    Sign in
                                </Link>
                                <Link to="/register" className="btn btn-primary btn-sm">
                                    Get Started <ArrowRight size={14} />
                                </Link>
                            </>
                        )}
                    </div>
                </div>
            </header>

            {/* Hero */}
            <section className="landing-container">
                <div className="landing-hero">
                    <div>
                        <div className="landing-eyebrow">
                            <Zap size={14} color="#33a7f5" />
                            Automated Salary Allocation · Built for Nigeria
                        </div>
                        <h1 className="landing-title">
                            Put every payday on{' '}
                            <span style={{ color: 'var(--brand-primary)' }}>autopilot.</span>
                        </h1>
                        <p className="landing-subtitle">
                            Receive your salary into a dedicated PaySplit collection account and
                            automatically distribute it across goal-based savings wallets and
                            external bank beneficiaries in strict priority order.
                        </p>

                        <div className="row" style={{ marginTop: 28, flexWrap: 'wrap', gap: 12 }}>
                            <Link
                                to={isAuthenticated ? dashboardPath : '/register'}
                                className="btn btn-primary"
                            >
                                {isAuthenticated ? 'Go to Dashboard' : 'Create Free Account'}{' '}
                                <ArrowRight size={16} />
                            </Link>
                            {!isAuthenticated && (
                                <Link to="/login" className="btn btn-secondary">
                                    Sign in to existing account
                                </Link>
                            )}
                        </div>

                        <div
                            className="row"
                            style={{
                                marginTop: 28,
                                flexWrap: 'wrap',
                                gap: 18,
                                fontSize: 13,
                                color: 'var(--ink-muted)',
                            }}
                        >
                            <span className="row" style={{ gap: 6 }}>
                                <CheckCircle2 size={15} color="#067647" /> Double-entry ledger
                            </span>
                            <span className="row" style={{ gap: 6 }}>
                                <CheckCircle2 size={15} color="#067647" /> Dojah KYC & Liveness
                            </span>
                            <span className="row" style={{ gap: 6 }}>
                                <CheckCircle2 size={15} color="#067647" /> Paystack Sandbox
                            </span>
                        </div>
                    </div>

                    {/* Obsidian Hero Breakdown Card */}
                    <div className="card-dark">
                        <div className="row-between" style={{ marginBottom: 16 }}>
                            <div className="row" style={{ gap: 8 }}>
                                <Landmark size={17} color="#33a7f5" />
                                <span
                                    style={{
                                        fontSize: 12,
                                        textTransform: 'uppercase',
                                        letterSpacing: '0.06em',
                                        color: 'rgba(255,255,255,0.65)',
                                        fontWeight: 600,
                                    }}
                                >
                                    Automatic Payday Split
                                </span>
                            </div>
                            <span className="brand-pill">Instant Execution</span>
                        </div>

                        <div style={{ marginBottom: 20 }}>
                            <div style={{ fontSize: 12.5, color: 'rgba(255,255,255,0.62)' }}>
                                Confirmed Salary Received
                            </div>
                            <div
                                style={{
                                    fontSize: 32,
                                    fontWeight: 800,
                                    fontFamily: 'var(--font-display)',
                                    letterSpacing: '-0.03em',
                                }}
                            >
                                ₦600,000.00
                            </div>
                        </div>

                        <div className="stack-sm" style={{ gap: 10 }}>
                            {[
                                ['P1', 'Emergency Fund (10%)', 'Wallet', '₦60,000.00'],
                                ['P2', 'Mum — Family Support', 'Beneficiary', '₦100,000.00'],
                                ['P3', 'Rent Vault', 'Wallet', '₦200,000.00'],
                                ['P4', 'Brother — Stipend', 'Beneficiary', '₦50,000.00'],
                            ].map(([p, name, type, amount]) => (
                                <div
                                    key={p}
                                    className="row-between"
                                    style={{
                                        background: 'rgba(255,255,255,0.06)',
                                        border: '1px solid rgba(255,255,255,0.1)',
                                        borderRadius: 12,
                                        padding: '11px 14px',
                                    }}
                                >
                                    <div className="row" style={{ gap: 10 }}>
                                        <span
                                            style={{
                                                fontSize: 11,
                                                fontWeight: 700,
                                                padding: '2px 7px',
                                                borderRadius: 6,
                                                background: 'rgba(51,167,245,0.2)',
                                                color: '#7cc9ff',
                                            }}
                                        >
                                            {p}
                                        </span>
                                        <div>
                                            <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                                                {name}
                                            </div>
                                            <div
                                                style={{
                                                    fontSize: 11.5,
                                                    color: 'rgba(255,255,255,0.58)',
                                                }}
                                            >
                                                {type}
                                            </div>
                                        </div>
                                    </div>
                                    <strong style={{ fontSize: 14 }}>{amount}</strong>
                                </div>
                            ))}
                        </div>

                        <div
                            className="row-between"
                            style={{
                                marginTop: 16,
                                paddingTop: 14,
                                borderTop: '1px solid rgba(255,255,255,0.12)',
                                fontSize: 13.5,
                            }}
                        >
                            <span style={{ color: 'rgba(255,255,255,0.68)' }}>
                                Remaining in Salary Account
                            </span>
                            <strong style={{ color: '#7cc9ff', fontSize: 15 }}>₦190,000.00</strong>
                        </div>
                    </div>
                </div>
            </section>

            {/* Interactive Priority Split Simulator */}
            <section id="simulator" className="landing-section">
                <div className="landing-container">
                    <div className="card" style={{ padding: 28 }}>
                        <div className="row-between" style={{ marginBottom: 20 }}>
                            <div>
                                <span className="badge badge-info" style={{ marginBottom: 8 }}>
                                    Interactive Rule Engine Preview
                                </span>
                                <h2 style={{ fontSize: 24 }}>
                                    See how priority &amp; full-or-skip protection works
                                </h2>
                                <p className="muted" style={{ fontSize: 14, marginTop: 4 }}>
                                    Drag the slider below — try dropping below ₦350,000 to watch
                                    PaySplit skip a rule it can&apos;t fully cover while still
                                    funding lower-priority rules.
                                </p>
                            </div>
                            <span
                                className={`badge ${
                                    simulation.overallStatus === 'Successful'
                                        ? 'badge-success'
                                        : 'badge-warning'
                                }`}
                            >
                                {simulation.overallStatus}
                            </span>
                        </div>

                        <div
                            style={{
                                background: 'var(--bg-canvas)',
                                border: '1px solid var(--border-default)',
                                borderRadius: 14,
                                padding: 18,
                                marginBottom: 18,
                            }}
                        >
                            <div className="row-between" style={{ marginBottom: 8 }}>
                                <label
                                    htmlFor="landing-salary-slider"
                                    style={{ fontSize: 13.5, fontWeight: 600 }}
                                >
                                    Incoming Monthly Salary
                                </label>
                                <strong
                                    style={{
                                        fontSize: 22,
                                        fontFamily: 'var(--font-display)',
                                        color: 'var(--brand-primary)',
                                    }}
                                >
                                    {formatNaira(simulation.baseKobo)}
                                </strong>
                            </div>
                            <input
                                id="landing-salary-slider"
                                type="range"
                                className="sim-range"
                                min={150_000}
                                max={1_200_000}
                                step={25_000}
                                value={salaryNaira}
                                onChange={(e) => setSalaryNaira(Number(e.target.value))}
                            />
                            <div className="row-between muted" style={{ fontSize: 12, marginTop: 4 }}>
                                <span>₦150,000</span>
                                <span>₦600,000</span>
                                <span>₦1,200,000</span>
                            </div>
                        </div>

                        <div className="table-wrap">
                            <table className="data-table">
                                <thead>
                                    <tr>
                                        <th>Priority</th>
                                        <th>Rule &amp; Destination</th>
                                        <th>Instruction</th>
                                        <th>Requested</th>
                                        <th>Outcome</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {simulation.items.map((item) => (
                                        <tr key={item.id}>
                                            <td>
                                                <span className="badge badge-info">
                                                    P{item.priority}
                                                </span>
                                            </td>
                                            <td>
                                                <strong>{item.name}</strong>
                                                <div className="muted" style={{ fontSize: 12 }}>
                                                    {item.destinationType}
                                                </div>
                                            </td>
                                            <td>
                                                {item.ruleType === 'percentage'
                                                    ? `${item.percentage}% of original salary`
                                                    : formatNaira(item.fixedAmountKobo)}
                                            </td>
                                            <td>{formatNaira(item.requestedKobo)}</td>
                                            <td>
                                                {item.status === 'executed' ? (
                                                    <span className="badge badge-success">
                                                        Allocated {formatNaira(item.allocatedKobo)}
                                                    </span>
                                                ) : (
                                                    <span className="badge badge-danger">
                                                        Skipped — Insufficient Funds
                                                    </span>
                                                )}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>

                        <div className="grid-3" style={{ marginTop: 18 }}>
                            <div className="stat-card">
                                <span className="stat-label">Allocated to Wallets</span>
                                <strong style={{ fontSize: 18 }}>
                                    {formatNaira(simulation.walletsKobo)}
                                </strong>
                            </div>
                            <div className="stat-card">
                                <span className="stat-label">Transferred to Beneficiaries</span>
                                <strong style={{ fontSize: 18 }}>
                                    {formatNaira(simulation.beneficiariesKobo)}
                                </strong>
                            </div>
                            <div className="stat-card">
                                <span className="stat-label">Remaining in Salary Account</span>
                                <strong style={{ fontSize: 18 }}>
                                    {formatNaira(simulation.remainingKobo)}
                                </strong>
                            </div>
                        </div>
                    </div>
                </div>
            </section>

            {/* How it works */}
            <section id="how-it-works" className="landing-section" style={{ paddingTop: 20 }}>
                <div className="landing-container">
                    <div style={{ marginBottom: 28 }}>
                        <h2 style={{ fontSize: 28 }}>How PaySplit works</h2>
                        <p className="muted" style={{ fontSize: 15, marginTop: 6 }}>
                            Three steps from signup to fully automated salary distribution.
                        </p>
                    </div>

                    <div className="grid-3">
                        <div className="card">
                            <span className="step-num">01</span>
                            <h3 style={{ fontSize: 18, marginBottom: 8 }}>
                                Verify &amp; Get Your Salary Account
                            </h3>
                            <p className="muted" style={{ fontSize: 14 }}>
                                Complete email verification and Nigerian BVN/NIN + liveness KYC via
                                Dojah to unlock your dedicated Paystack collection account.
                            </p>
                        </div>
                        <div className="card">
                            <span className="step-num">02</span>
                            <h3 style={{ fontSize: 18, marginBottom: 8 }}>
                                Configure Wallets, Beneficiaries &amp; Rules
                            </h3>
                            <p className="muted" style={{ fontSize: 14 }}>
                                Create savings wallets with optional targets, verify bank
                                beneficiaries, and rank fixed or percentage rules from Priority 1 to
                                10.
                            </p>
                        </div>
                        <div className="card">
                            <span className="step-num">03</span>
                            <h3 style={{ fontSize: 18, marginBottom: 8 }}>
                                Receive Salary &amp; Track Every Kobo
                            </h3>
                            <p className="muted" style={{ fontSize: 14 }}>
                                The moment confirmed salary arrives, PaySplit runs your rules
                                automatically, leaves any remainder safe, and generates PDF receipts
                                and statements.
                            </p>
                        </div>
                    </div>
                </div>
            </section>

            {/* Security & Fintech Architecture Highlights */}
            <section id="features" className="landing-section" style={{ paddingTop: 20 }}>
                <div className="landing-container">
                    <div style={{ marginBottom: 28 }}>
                        <h2 style={{ fontSize: 28 }}>Engineered for financial accuracy</h2>
                        <p className="muted" style={{ fontSize: 15, marginTop: 6 }}>
                            Built from the ground up with real banking invariants — nothing is lost,
                            double-paid, or silently rounded up.
                        </p>
                    </div>

                    <div className="grid-2">
                        <div className="card row" style={{ alignItems: 'flex-start', gap: 14 }}>
                            <Split size={22} color="#33a7f5" style={{ flexShrink: 0, marginTop: 2 }} />
                            <div>
                                <h3 style={{ fontSize: 16.5, marginBottom: 5 }}>
                                    Zero-Sum Double-Entry Ledger
                                </h3>
                                <p className="muted" style={{ fontSize: 13.5 }}>
                                    Every naira moves in integer kobo with balanced DEBIT/CREDIT
                                    legs and row-level locking. Balances are always computed from
                                    authoritative ledger records.
                                </p>
                            </div>
                        </div>

                        <div className="card row" style={{ alignItems: 'flex-start', gap: 14 }}>
                            <ShieldCheck
                                size={22}
                                color="#33a7f5"
                                style={{ flexShrink: 0, marginTop: 2 }}
                            />
                            <div>
                                <h3 style={{ fontSize: 16.5, marginBottom: 5 }}>
                                    Idempotent &amp; Retry-Safe Transfers
                                </h3>
                                <p className="muted" style={{ fontSize: 13.5 }}>
                                    Duplicate webhooks can never trigger a second split, and
                                    uncertain/timed-out transfers must be reconciled with Paystack
                                    before any retry is allowed.
                                </p>
                            </div>
                        </div>

                        <div className="card row" style={{ alignItems: 'flex-start', gap: 14 }}>
                            <Wallet size={22} color="#33a7f5" style={{ flexShrink: 0, marginTop: 2 }} />
                            <div>
                                <h3 style={{ fontSize: 16.5, marginBottom: 5 }}>
                                    Flexible Internal Wallets
                                </h3>
                                <p className="muted" style={{ fontSize: 13.5 }}>
                                    Track progress toward savings goals without locking your funds —
                                    move money back to your salary account anytime with zero fees.
                                </p>
                            </div>
                        </div>

                        <div className="card row" style={{ alignItems: 'flex-start', gap: 14 }}>
                            <ReceiptText
                                size={22}
                                color="#33a7f5"
                                style={{ flexShrink: 0, marginTop: 2 }}
                            />
                            <div>
                                <h3 style={{ fontSize: 16.5, marginBottom: 5 }}>
                                    Instant Receipts &amp; Reconciled Statements
                                </h3>
                                <p className="muted" style={{ fontSize: 13.5 }}>
                                    Inspect double-entry legs on any transaction, download branded
                                    PDF receipts, and export period-filtered CSV or PDF account
                                    statements.
                                </p>
                            </div>
                        </div>
                    </div>
                </div>
            </section>

            {/* Bottom CTA */}
            <section className="landing-section" style={{ paddingTop: 12 }}>
                <div className="landing-container">
                    <div className="card-dark row-between" style={{ padding: 36, gap: 20 }}>
                        <div>
                            <h2 style={{ fontSize: 26, marginBottom: 8 }}>
                                Ready to automate your next payday?
                            </h2>
                            <p style={{ color: 'rgba(255,255,255,0.72)', fontSize: 15 }}>
                                Create a PaySplit sandbox account in under a minute and test the
                                complete salary split flow end to end.
                            </p>
                        </div>
                        <div className="row" style={{ gap: 12 }}>
                            <Link
                                to={isAuthenticated ? dashboardPath : '/register'}
                                className="btn btn-brand"
                            >
                                {isAuthenticated ? 'Open Workspace' : 'Create Free Account'}{' '}
                                <ArrowRight size={16} />
                            </Link>
                        </div>
                    </div>
                </div>
            </section>

            <footer className="landing-footer">
                <div className="landing-container row-between">
                    <div className="row" style={{ gap: 8 }}>
                        <span className="brand-mark" style={{ width: 26, height: 26, fontSize: 12 }}>
                            PS
                        </span>
                        <strong style={{ color: 'var(--ink-primary)' }}>PaySplit</strong>
                        <span>· Automated Salary Distribution</span>
                    </div>
                    <span>Sandbox Environment · Double-Entry Ledger</span>
                </div>
            </footer>
        </div>
    );
}
