import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { apiFetch } from '../../api/client.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { AuthLayout } from '../../components/AuthLayout.jsx';
import { AlertBanner } from '../../components/UI.jsx';

export function VerifyEmailPage() {
    const location = useLocation();
    const navigate = useNavigate();
    const { setSession } = useAuth();

    const [email, setEmail] = useState(location.state?.email || '');
    const [code, setCode] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [resending, setResending] = useState(false);
    const [error, setError] = useState('');
    const [info, setInfo] = useState(location.state?.message || '');

    async function handleVerify(e) {
        e.preventDefault();
        setError('');
        setSubmitting(true);

        try {
            const res = await apiFetch('/auth/verify-email', {
                method: 'POST',
                body: { email, code: code.trim() },
                token: null,
            });
            setSession(res.data.token, res.data.user);
            navigate('/dashboard', { replace: true });
        } catch (err) {
            setError(err.message || 'Invalid or expired verification code.');
        } finally {
            setSubmitting(false);
        }
    }

    async function handleResend() {
        setError('');
        setInfo('');
        if (!email.trim()) {
            setError('Enter your email address first.');
            return;
        }
        setResending(true);
        try {
            const res = await apiFetch('/auth/resend-verification', {
                method: 'POST',
                body: { email },
                token: null,
            });
            setInfo(res.message || 'A fresh 6-digit verification code has been sent.');
        } catch (err) {
            setError(err.message || 'Unable to resend verification code right now.');
        } finally {
            setResending(false);
        }
    }

    return (
        <AuthLayout
            title="Verify your email"
            subtitle="Enter the 6-digit verification code we sent to your inbox."
        >
            <form className="form-stack" onSubmit={handleVerify}>
                {info && <AlertBanner tone="success">{info}</AlertBanner>}
                {error && <AlertBanner tone="danger">{error}</AlertBanner>}

                <div className="field">
                    <label htmlFor="verify-email">Email address</label>
                    <input
                        id="verify-email"
                        type="email"
                        className="input"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        required
                    />
                </div>

                <div className="field">
                    <label htmlFor="verify-code">6-digit verification code</label>
                    <input
                        id="verify-code"
                        className="input mono"
                        placeholder="123456"
                        maxLength={6}
                        value={code}
                        onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                        style={{ letterSpacing: '0.28em', fontSize: 18, textAlign: 'center' }}
                        required
                    />
                </div>

                <button type="submit" className="btn btn-primary" disabled={submitting}>
                    {submitting ? 'Verifying...' : 'Verify email & continue'}
                </button>

                <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={handleResend}
                    disabled={resending}
                >
                    {resending ? 'Sending...' : 'Resend verification code'}
                </button>

                <p style={{ textAlign: 'center', fontSize: 13.5, color: 'var(--ink-muted)' }}>
                    <Link to="/login" style={{ color: 'var(--brand-primary)', fontWeight: 600 }}>
                        Back to sign in
                    </Link>
                </p>
            </form>
        </AuthLayout>
    );
}
