import { useState, useEffect } from 'react';
import { apiFetch } from '../../api/client.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { formatDate } from '../../utils/format.js';
import { AlertBanner, LoadingState } from '../../components/UI.jsx';

export function SettingsPage() {
    const { user, refreshUser } = useAuth();
    const [profile, setProfile] = useState({
        firstName: user?.firstName || '',
        lastName: user?.lastName || '',
        country: user?.country || 'NG',
        phoneNumber: user?.phoneNumber || '',
    });
    const [salaryDay, setSalaryDay] = useState(user?.expectedSalaryDay || 25);
    const [prefs, setPrefs] = useState(null);
    const [passwords, setPasswords] = useState({
        currentPassword: '',
        newPassword: '',
        confirmPassword: '',
    });

    const [savingSection, setSavingSection] = useState('');
    const [error, setError] = useState('');
    const [toast, setToast] = useState('');

    useEffect(() => {
        if (user) {
            setProfile({
                firstName: user.firstName || '',
                lastName: user.lastName || '',
                country: user.country || 'NG',
                phoneNumber: user.phoneNumber || '',
            });
            if (user.expectedSalaryDay) {
                setSalaryDay(user.expectedSalaryDay);
            }
        }
    }, [user]);

    useEffect(() => {
        apiFetch('/notifications/preferences')
            .then((res) => setPrefs(res.data.preferences))
            .catch(() => {});
    }, []);

    async function handleProfileSubmit(e) {
        e.preventDefault();
        setError('');
        setToast('');
        setSavingSection('profile');
        try {
            await apiFetch('/profile', { method: 'PATCH', body: profile });
            await refreshUser();
            setToast('Profile updated successfully.');
        } catch (err) {
            setError(err.message || 'Could not update profile.');
        } finally {
            setSavingSection('');
        }
    }

    async function handleSalaryDaySubmit(e) {
        e.preventDefault();
        setError('');
        setToast('');
        setSavingSection('salaryDay');
        try {
            await apiFetch('/profile/salary-day', {
                method: 'PATCH',
                body: { expectedSalaryDay: Number(salaryDay) },
            });
            await refreshUser();
            setToast('Expected monthly salary day updated.');
        } catch (err) {
            setError(err.message || 'Could not update salary day.');
        } finally {
            setSavingSection('');
        }
    }

    async function handleTogglePref(key, value) {
        setError('');
        setToast('');
        try {
            const res = await apiFetch('/notifications/preferences', {
                method: 'PATCH',
                body: { [key]: value },
            });
            setPrefs(res.data.preferences);
            setToast('Notification preference saved.');
        } catch (err) {
            setError(err.message || 'Could not update preference.');
        }
    }

    async function handlePasswordSubmit(e) {
        e.preventDefault();
        setError('');
        setToast('');
        if (passwords.newPassword !== passwords.confirmPassword) {
            setError('New passwords do not match.');
            return;
        }
        setSavingSection('password');
        try {
            await apiFetch('/profile/change-password', {
                method: 'POST',
                body: {
                    currentPassword: passwords.currentPassword,
                    newPassword: passwords.newPassword,
                    confirmPassword: passwords.confirmPassword,
                },
            });
            setPasswords({ currentPassword: '', newPassword: '', confirmPassword: '' });
            setToast('Password changed successfully.');
        } catch (err) {
            setError(err.message || 'Could not change password.');
        } finally {
            setSavingSection('');
        }
    }

    return (
        <div className="stack-md" style={{ gap: 20 }}>
            <div>
                <h1 style={{ fontSize: 26 }}>Settings</h1>
                <p className="muted" style={{ fontSize: 14, marginTop: 2 }}>
                    Manage your profile, expected payday schedule, notification preferences, and
                    account security.
                </p>
            </div>

            {toast && <AlertBanner tone="success">{toast}</AlertBanner>}
            {error && <AlertBanner tone="danger">{error}</AlertBanner>}

            <div className="grid-2">
                {/* Profile Setup */}
                <div className="card">
                    <h3 style={{ fontSize: 17, marginBottom: 14 }}>Profile Information</h3>
                    <form className="form-stack" onSubmit={handleProfileSubmit}>
                        <div className="form-row">
                            <div className="field">
                                <label htmlFor="set-first">First Name</label>
                                <input
                                    id="set-first"
                                    className="input"
                                    value={profile.firstName}
                                    onChange={(e) =>
                                        setProfile({ ...profile, firstName: e.target.value })
                                    }
                                    required
                                />
                            </div>
                            <div className="field">
                                <label htmlFor="set-last">Last Name</label>
                                <input
                                    id="set-last"
                                    className="input"
                                    value={profile.lastName}
                                    onChange={(e) =>
                                        setProfile({ ...profile, lastName: e.target.value })
                                    }
                                    required
                                />
                            </div>
                        </div>

                        <div className="form-row">
                            <div className="field">
                                <label htmlFor="set-country">Country</label>
                                <select
                                    id="set-country"
                                    className="select"
                                    value={profile.country}
                                    onChange={(e) =>
                                        setProfile({ ...profile, country: e.target.value })
                                    }
                                >
                                    <option value="NG">Nigeria (NG)</option>
                                    <option value="GB">United Kingdom (GB)</option>
                                    <option value="US">United States (US)</option>
                                    <option value="GH">Ghana (GH)</option>
                                    <option value="KE">Kenya (KE)</option>
                                </select>
                            </div>
                            <div className="field">
                                <label htmlFor="set-phone">Phone Number</label>
                                <input
                                    id="set-phone"
                                    className="input"
                                    placeholder={
                                        profile.country === 'NG' ? '08012345678' : '+447911123456'
                                    }
                                    value={profile.phoneNumber}
                                    onChange={(e) =>
                                        setProfile({ ...profile, phoneNumber: e.target.value })
                                    }
                                    required
                                />
                            </div>
                        </div>

                        <div>
                            <button
                                type="submit"
                                className="btn btn-primary"
                                disabled={savingSection === 'profile'}
                            >
                                {savingSection === 'profile' ? 'Saving...' : 'Save Profile'}
                            </button>
                        </div>
                    </form>
                </div>

                {/* Expected Salary Day */}
                <div className="card">
                    <h3 style={{ fontSize: 17, marginBottom: 6 }}>Expected Monthly Salary Day</h3>
                    <p className="muted" style={{ fontSize: 13, marginBottom: 14 }}>
                        Helps PaySplit display your next expected payday. Months with fewer days
                        automatically clamp to the last day of the month. This is an estimate only
                        and never triggers an automatic split on its own.
                    </p>
                    <form className="form-stack" onSubmit={handleSalaryDaySubmit}>
                        <div className="field">
                            <label htmlFor="set-day">Day of Month (1 – 31)</label>
                            <input
                                id="set-day"
                                type="number"
                                min="1"
                                max="31"
                                className="input"
                                value={salaryDay}
                                onChange={(e) => setSalaryDay(e.target.value)}
                                required
                            />
                            {user?.nextExpectedSalaryDate && (
                                <span className="field-hint">
                                    Next expected salary date:{' '}
                                    <strong>{formatDate(user.nextExpectedSalaryDate)}</strong>{' '}
                                    (Estimated)
                                </span>
                            )}
                        </div>
                        <div>
                            <button
                                type="submit"
                                className="btn btn-primary"
                                disabled={savingSection === 'salaryDay'}
                            >
                                {savingSection === 'salaryDay'
                                    ? 'Updating...'
                                    : 'Update Expected Payday'}
                            </button>
                        </div>
                    </form>
                </div>
            </div>

            <div className="grid-2">
                {/* Notification Preferences */}
                <div className="card">
                    <h3 style={{ fontSize: 17, marginBottom: 6 }}>Notification Preferences</h3>
                    <p className="muted" style={{ fontSize: 13, marginBottom: 16 }}>
                        Mandatory security, email verification, and KYC status notices are always
                        delivered. Customize optional transactional alerts below:
                    </p>
                    {!prefs ? (
                        <LoadingState label="Loading preferences..." />
                    ) : (
                        <div className="stack-sm" style={{ gap: 12 }}>
                            {[
                                ['emailSalaryReceived', 'Email me when salary is received'],
                                ['emailDisbursementReceipt', 'Email receipts for completed disbursements'],
                                ['emailFailedTransfer', 'Email alerts when a transfer fails'],
                                ['emailMonthlySummary', 'Email monthly split execution summaries'],
                                ['inAppEnabled', 'Enable optional in-app notifications'],
                            ].map(([key, label]) => (
                                <label
                                    key={key}
                                    className="row-between"
                                    style={{
                                        padding: '10px 12px',
                                        border: '1px solid var(--border-default)',
                                        borderRadius: 10,
                                        cursor: 'pointer',
                                        fontSize: 13.5,
                                    }}
                                >
                                    <span>{label}</span>
                                    <input
                                        type="checkbox"
                                        checked={Boolean(prefs[key])}
                                        onChange={(e) => handleTogglePref(key, e.target.checked)}
                                    />
                                </label>
                            ))}
                        </div>
                    )}
                </div>

                {/* Change Password */}
                <div className="card">
                    <h3 style={{ fontSize: 17, marginBottom: 14 }}>Change Password</h3>
                    <form className="form-stack" onSubmit={handlePasswordSubmit}>
                        <div className="field">
                            <label htmlFor="pw-cur">Current Password</label>
                            <input
                                id="pw-cur"
                                type="password"
                                className="input"
                                value={passwords.currentPassword}
                                onChange={(e) =>
                                    setPasswords({ ...passwords, currentPassword: e.target.value })
                                }
                                required
                            />
                        </div>
                        <div className="field">
                            <label htmlFor="pw-new">New Password</label>
                            <input
                                id="pw-new"
                                type="password"
                                className="input"
                                value={passwords.newPassword}
                                onChange={(e) =>
                                    setPasswords({ ...passwords, newPassword: e.target.value })
                                }
                                required
                            />
                        </div>
                        <div className="field">
                            <label htmlFor="pw-conf">Confirm New Password</label>
                            <input
                                id="pw-conf"
                                type="password"
                                className="input"
                                value={passwords.confirmPassword}
                                onChange={(e) =>
                                    setPasswords({ ...passwords, confirmPassword: e.target.value })
                                }
                                required
                            />
                        </div>
                        <div>
                            <button
                                type="submit"
                                className="btn btn-primary"
                                disabled={savingSection === 'password'}
                            >
                                {savingSection === 'password' ? 'Updating...' : 'Change Password'}
                            </button>
                        </div>
                    </form>
                </div>
            </div>
        </div>
    );
}
