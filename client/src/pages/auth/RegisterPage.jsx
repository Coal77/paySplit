import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { apiFetch } from '../../api/client.js';
import { AuthLayout } from '../../components/AuthLayout.jsx';
import { AlertBanner } from '../../components/UI.jsx';

export function RegisterPage() {
    const navigate = useNavigate();
    const [form, setForm] = useState({
        firstName: '',
        lastName: '',
        email: '',
        password: '',
        confirmPassword: '',
    });
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState('');

    function updateField(key, value) {
        setForm((prev) => ({ ...prev, [key]: value }));
    }

    async function handleSubmit(e) {
        e.preventDefault();
        setError('');

        if (form.password !== form.confirmPassword) {
            setError('Passwords do not match.');
            return;
        }

        setSubmitting(true);
        try {
            const res = await apiFetch('/auth/register', {
                method: 'POST',
                body: form,
                token: null,
            });
            const sandboxCode = res.data?.sandboxVerificationCode || '';
            navigate('/verify-email', {
                state: {
                    email: form.email,
                    sandboxCode,
                    message: sandboxCode
                        ? 'Account created! Resend sandbox restricts email delivery to your Resend owner address — use the sandbox verification code shown below.'
                        : 'Account created! Enter the 6-digit code sent to your email.',
                },
            });
        } catch (err) {
            setError(err.message || 'Unable to create account.');
        } finally {
            setSubmitting(false);
        }
    }

    return (
        <AuthLayout
            title="Create your PaySplit account"
            subtitle="Set up automated salary distribution in minutes."
        >
            <form className="form-stack" onSubmit={handleSubmit}>
                {error && <AlertBanner tone="danger">{error}</AlertBanner>}

                <div className="form-row">
                    <div className="field">
                        <label htmlFor="reg-first">First name</label>
                        <input
                            id="reg-first"
                            className="input"
                            placeholder="Ada"
                            value={form.firstName}
                            onChange={(e) => updateField('firstName', e.target.value)}
                            required
                        />
                    </div>
                    <div className="field">
                        <label htmlFor="reg-last">Last name</label>
                        <input
                            id="reg-last"
                            className="input"
                            placeholder="Okafor"
                            value={form.lastName}
                            onChange={(e) => updateField('lastName', e.target.value)}
                            required
                        />
                    </div>
                </div>

                <div className="field">
                    <label htmlFor="reg-email">Email address</label>
                    <input
                        id="reg-email"
                        type="email"
                        className="input"
                        placeholder="ada@example.com"
                        value={form.email}
                        onChange={(e) => updateField('email', e.target.value)}
                        required
                    />
                </div>

                <div className="field">
                    <label htmlFor="reg-password">Password</label>
                    <input
                        id="reg-password"
                        type="password"
                        className="input"
                        placeholder="Min 8 chars, upper, lower & number"
                        value={form.password}
                        onChange={(e) => updateField('password', e.target.value)}
                        required
                    />
                    <span className="field-hint">
                        At least 8 characters with uppercase, lowercase, and a number.
                    </span>
                </div>

                <div className="field">
                    <label htmlFor="reg-confirm">Confirm password</label>
                    <input
                        id="reg-confirm"
                        type="password"
                        className="input"
                        placeholder="Re-enter your password"
                        value={form.confirmPassword}
                        onChange={(e) => updateField('confirmPassword', e.target.value)}
                        required
                    />
                </div>

                <button type="submit" className="btn btn-primary" disabled={submitting}>
                    {submitting ? 'Creating account...' : 'Create account'}
                </button>

                <p style={{ textAlign: 'center', fontSize: 13.5, color: 'var(--ink-muted)' }}>
                    Already have an account?{' '}
                    <Link to="/login" style={{ color: 'var(--brand-primary)', fontWeight: 600 }}>
                        Sign in
                    </Link>
                </p>
            </form>
        </AuthLayout>
    );
}
