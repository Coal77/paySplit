import { useState } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { apiFetch } from '../../api/client.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { AuthLayout } from '../../components/AuthLayout.jsx';
import { AlertBanner } from '../../components/UI.jsx';

export function LoginPage() {
    const navigate = useNavigate();
    const location = useLocation();
    const { setSession } = useAuth();

    const [email, setEmail] = useState(location.state?.email || '');
    const [password, setPassword] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState('');

    const infoBanner = location.state?.message || '';

    async function handleSubmit(e) {
        e.preventDefault();
        setError('');
        setSubmitting(true);

        try {
            const res = await apiFetch('/auth/login', {
                method: 'POST',
                body: { email, password },
                token: null,
            });
            const { token, user } = res.data;
            setSession(token, user);

            if (user.role === 'admin') {
                navigate('/admin', { replace: true });
            } else {
                navigate('/dashboard', { replace: true });
            }
        } catch (err) {
            if (err.code === 'EMAIL_NOT_VERIFIED') {
                navigate('/verify-email', {
                    state: {
                        email,
                        message: 'Please verify your email address before signing in.',
                    },
                });
                return;
            }
            setError(err.message || 'Unable to sign in.');
        } finally {
            setSubmitting(false);
        }
    }

    return (
        <AuthLayout
            title="Welcome back"
            subtitle="Sign in to your PaySplit customer or admin account."
        >
            <form className="form-stack" onSubmit={handleSubmit}>
                {infoBanner && <AlertBanner tone="success">{infoBanner}</AlertBanner>}
                {error && <AlertBanner tone="danger">{error}</AlertBanner>}

                <div className="field">
                    <label htmlFor="login-email">Email address</label>
                    <input
                        id="login-email"
                        type="email"
                        className="input"
                        placeholder="you@example.com"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        required
                        autoComplete="email"
                    />
                </div>

                <div className="field">
                    <div className="row-between">
                        <label htmlFor="login-password">Password</label>
                        <Link
                            to="/forgot-password"
                            style={{ fontSize: 12.5, color: 'var(--brand-primary)', fontWeight: 600 }}
                        >
                            Forgot password?
                        </Link>
                    </div>
                    <input
                        id="login-password"
                        type="password"
                        className="input"
                        placeholder="Enter your password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        required
                        autoComplete="current-password"
                    />
                </div>

                <button type="submit" className="btn btn-primary" disabled={submitting}>
                    {submitting ? 'Signing in...' : 'Sign in'}
                </button>

                <p style={{ textAlign: 'center', fontSize: 13.5, color: 'var(--ink-muted)' }}>
                    New to PaySplit?{' '}
                    <Link
                        to="/register"
                        style={{ color: 'var(--brand-primary)', fontWeight: 600 }}
                    >
                        Create an account
                    </Link>
                </p>
            </form>
        </AuthLayout>
    );
}
