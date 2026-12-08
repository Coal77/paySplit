import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { apiFetch } from '../../api/client.js';
import { AuthLayout } from '../../components/AuthLayout.jsx';
import { AlertBanner } from '../../components/UI.jsx';

export function ForgotPasswordPage() {
    const navigate = useNavigate();
    const [step, setStep] = useState('request');
    const [email, setEmail] = useState('');
    const [code, setCode] = useState('');
    const [newPassword, setNewPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState('');
    const [info, setInfo] = useState('');
    const [sandboxCode, setSandboxCode] = useState('');

    async function handleRequestCode(e) {
        e.preventDefault();
        setError('');
        setSubmitting(true);
        try {
            const res = await apiFetch('/auth/forgot-password', {
                method: 'POST',
                body: { email },
                token: null,
            });
            const nextSandboxCode = res.data?.sandboxResetCode || '';
            setSandboxCode(nextSandboxCode);
            setInfo(
                nextSandboxCode
                    ? 'Resend sandbox restricts external recipients without a verified domain. Use the sandbox reset code below.'
                    : res.message || 'If that account exists, a 6-digit reset code was sent.'
            );
            setStep('reset');
        } catch (err) {
            setError(err.message || 'Could not initiate password reset.');
        } finally {
            setSubmitting(false);
        }
    }

    async function handleReset(e) {
        e.preventDefault();
        setError('');
        if (newPassword !== confirmPassword) {
            setError('Passwords do not match.');
            return;
        }
        setSubmitting(true);
        try {
            await apiFetch('/auth/reset-password', {
                method: 'POST',
                body: { email, code: code.trim(), newPassword, confirmPassword },
                token: null,
            });
            navigate('/login', {
                state: {
                    email,
                    message: 'Password reset successful. Sign in with your new password.',
                },
            });
        } catch (err) {
            setError(err.message || 'Unable to reset password.');
        } finally {
            setSubmitting(false);
        }
    }

    return (
        <AuthLayout
            title={step === 'request' ? 'Reset your password' : 'Set a new password'}
            subtitle={
                step === 'request'
                    ? 'Enter your email address and we will send you a 6-digit reset code.'
                    : 'Enter the 6-digit code from your email and choose a new password.'
            }
        >
            {step === 'request' ? (
                <form className="form-stack" onSubmit={handleRequestCode}>
                    {error && <AlertBanner tone="danger">{error}</AlertBanner>}
                    <div className="field">
                        <label htmlFor="fp-email">Email address</label>
                        <input
                            id="fp-email"
                            type="email"
                            className="input"
                            placeholder="you@example.com"
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            required
                        />
                    </div>
                    <button type="submit" className="btn btn-primary" disabled={submitting}>
                        {submitting ? 'Sending code...' : 'Send reset code'}
                    </button>
                    <p style={{ textAlign: 'center', fontSize: 13.5, color: 'var(--ink-muted)' }}>
                        <Link to="/login" style={{ color: 'var(--brand-primary)', fontWeight: 600 }}>
                            Back to sign in
                        </Link>
                    </p>
                </form>
            ) : (
                <form className="form-stack" onSubmit={handleReset}>
                    {info && <AlertBanner tone="info">{info}</AlertBanner>}
                    {sandboxCode && (
                        <AlertBanner tone="info" title="Sandbox Reset Code">
                            Your 6-digit reset code is <strong className="mono">{sandboxCode}</strong>
                        </AlertBanner>
                    )}
                    {error && <AlertBanner tone="danger">{error}</AlertBanner>}
                    <div className="field">
                        <label htmlFor="reset-code">6-digit reset code</label>
                        <input
                            id="reset-code"
                            className="input mono"
                            maxLength={6}
                            value={code}
                            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                            required
                        />
                    </div>
                    <div className="field">
                        <label htmlFor="reset-pass">New password</label>
                        <input
                            id="reset-pass"
                            type="password"
                            className="input"
                            value={newPassword}
                            onChange={(e) => setNewPassword(e.target.value)}
                            required
                        />
                    </div>
                    <div className="field">
                        <label htmlFor="reset-confirm">Confirm new password</label>
                        <input
                            id="reset-confirm"
                            type="password"
                            className="input"
                            value={confirmPassword}
                            onChange={(e) => setConfirmPassword(e.target.value)}
                            required
                        />
                    </div>
                    <button type="submit" className="btn btn-primary" disabled={submitting}>
                        {submitting ? 'Resetting...' : 'Reset password'}
                    </button>
                </form>
            )}
        </AuthLayout>
    );
}
