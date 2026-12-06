process.env.NODE_ENV = 'test';
import 'dotenv/config';

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import app from '../src/app.js';
import pool from '../src/config/db.js';
import { setEmailTransportForTest } from '../src/services/emailService.js';
import { requireKycApproved, requireAdmin } from '../src/middleware/auth.js';

const testId = crypto.randomBytes(6).toString('hex');
const testEmail = `auth.test.${testId}@example.com`;
const capturedEmails = [];

let server;
let baseUrl;
let accessToken;

function extractSixDigitCode(text) {
    const match = text.match(/\b(\d{6})\b/);
    assert.ok(match, `Expected a 6-digit code in email body: ${text}`);
    return match[1];
}

async function apiRequest(path, { method = 'GET', body, token } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) {
        headers.Authorization = `Bearer ${token}`;
    }

    const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    const json = await res.json();
    return { status: res.status, body: json };
}

describe('Auth, Verification, Profile & Authorization Guards (Step 2A)', () => {
    before(async () => {
        setEmailTransportForTest(async (email) => {
            capturedEmails.push(email);
            return { delivered: true, provider: 'test-capture' };
        });

        server = http.createServer(app);
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        const { port } = server.address();
        baseUrl = `http://127.0.0.1:${port}`;
    });

    after(async () => {
        setEmailTransportForTest(null);

        if (server) {
            await new Promise((resolve) => server.close(resolve));
        }

        // Remove only records created by this test run so the local DB stays clean.
        const { rows } = await pool.query('SELECT id FROM users WHERE email = $1', [testEmail]);
        if (rows.length > 0) {
            const userId = rows[0].id;
            await pool.query('DELETE FROM audit_logs WHERE actor_user_id = $1', [userId]);
            await pool.query('DELETE FROM verification_tokens WHERE user_id = $1', [userId]);
            await pool.query('DELETE FROM notification_preferences WHERE user_id = $1', [userId]);
            await pool.query('DELETE FROM users WHERE id = $1', [userId]);
        }

        await pool.end();
    });

    it('rejects registration with weak password or mismatched confirmPassword', async () => {
        const weak = await apiRequest('/api/auth/register', {
            method: 'POST',
            body: {
                firstName: 'Ada',
                lastName: 'Lovelace',
                email: testEmail,
                password: 'weak',
                confirmPassword: 'weak',
            },
        });
        assert.equal(weak.status, 400);
        assert.equal(weak.body.code, 'VALIDATION_ERROR');

        const mismatch = await apiRequest('/api/auth/register', {
            method: 'POST',
            body: {
                firstName: 'Ada',
                lastName: 'Lovelace',
                email: testEmail,
                password: 'Password123',
                confirmPassword: 'Password456',
            },
        });
        assert.equal(mismatch.status, 400);
        assert.equal(mismatch.body.code, 'VALIDATION_ERROR');
    });

    it('registers a new user, sends an OTP email, and rejects duplicate emails', async () => {
        const res = await apiRequest('/api/auth/register', {
            method: 'POST',
            body: {
                firstName: 'Ada',
                lastName: 'Lovelace',
                email: testEmail,
                password: 'Password123',
                confirmPassword: 'Password123',
            },
        });

        assert.equal(res.status, 201);
        assert.equal(res.body.data.user.email, testEmail);
        assert.equal(res.body.data.user.emailVerified, false);
        assert.equal(res.body.data.user.kycStatus, 'not_started');
        assert.equal(res.body.data.user.canPerformFinancialActions, false);
        assert.equal(res.body.data.user.password_hash, undefined);
        assert.equal(capturedEmails.length, 1);

        const dup = await apiRequest('/api/auth/register', {
            method: 'POST',
            body: {
                firstName: 'Ada',
                lastName: 'Lovelace',
                email: testEmail,
                password: 'Password123',
                confirmPassword: 'Password123',
            },
        });
        assert.equal(dup.status, 409);
        assert.equal(dup.body.code, 'EMAIL_ALREADY_REGISTERED');
    });

    it('blocks login until email is verified', async () => {
        const res = await apiRequest('/api/auth/login', {
            method: 'POST',
            body: {
                email: testEmail,
                password: 'Password123',
            },
        });

        assert.equal(res.status, 403);
        assert.equal(res.body.code, 'EMAIL_NOT_VERIFIED');
    });

    it('enforces resend cooldown and locks out an OTP after 5 invalid attempts', async () => {
        const tooSoon = await apiRequest('/api/auth/resend-verification', {
            method: 'POST',
            body: { email: testEmail },
        });
        assert.equal(tooSoon.status, 429);
        assert.equal(tooSoon.body.code, 'RESEND_COOLDOWN');

        const realCode = extractSixDigitCode(capturedEmails[0].text);
        const wrongCode = realCode === '111111' ? '222222' : '111111';

        for (let attempt = 1; attempt <= 4; attempt += 1) {
            const bad = await apiRequest('/api/auth/verify-email', {
                method: 'POST',
                body: { email: testEmail, code: wrongCode },
            });
            assert.equal(bad.status, 400);
            assert.equal(bad.body.code, 'INVALID_CODE');
        }

        const fifthBad = await apiRequest('/api/auth/verify-email', {
            method: 'POST',
            body: { email: testEmail, code: wrongCode },
        });
        assert.equal(fifthBad.status, 400);
        assert.equal(fifthBad.body.code, 'TOO_MANY_ATTEMPTS');

        // Even the real code should now be rejected because the token was invalidated.
        const locked = await apiRequest('/api/auth/verify-email', {
            method: 'POST',
            body: { email: testEmail, code: realCode },
        });
        assert.equal(locked.status, 400);
        assert.equal(locked.body.code, 'INVALID_OR_EXPIRED_CODE');
    });

    it('resends a fresh verification code after cooldown, verifies email, and issues a Bearer JWT', async () => {
        // Backdate previous token creation by 2 minutes to simulate cooldown expiry.
        await pool.query(
            `
            UPDATE verification_tokens
            SET created_at = NOW() - interval '2 minutes'
            WHERE user_id = (SELECT id FROM users WHERE email = $1)
            `,
            [testEmail]
        );

        const resend = await apiRequest('/api/auth/resend-verification', {
            method: 'POST',
            body: { email: testEmail },
        });
        assert.equal(resend.status, 200);
        assert.equal(capturedEmails.length, 2);

        const freshCode = extractSixDigitCode(capturedEmails[1].text);

        const verified = await apiRequest('/api/auth/verify-email', {
            method: 'POST',
            body: { email: testEmail, code: freshCode },
        });
        assert.equal(verified.status, 200);
        assert.equal(verified.body.data.user.emailVerified, true);
        assert.ok(verified.body.data.token);

        accessToken = verified.body.data.token;

        const me = await apiRequest('/api/auth/me', { token: accessToken });
        assert.equal(me.status, 200);
        assert.equal(me.body.data.user.email, testEmail);
        assert.equal(me.body.data.user.profileCompleted, false);
    });

    it('updates profile with normalized Nigerian phone and expected salary day', async () => {
        const profileRes = await apiRequest('/api/profile', {
            method: 'PATCH',
            token: accessToken,
            body: {
                country: 'ng',
                phoneNumber: '0803 123 4567',
            },
        });
        assert.equal(profileRes.status, 200);
        assert.equal(profileRes.body.data.user.country, 'NG');
        assert.equal(profileRes.body.data.user.phoneNumber, '+2348031234567');
        assert.equal(profileRes.body.data.user.profileCompleted, true);

        const salaryDayRes = await apiRequest('/api/profile/salary-day', {
            method: 'PATCH',
            token: accessToken,
            body: { expectedSalaryDay: 28 },
        });
        assert.equal(salaryDayRes.status, 200);
        assert.equal(salaryDayRes.body.data.user.expectedSalaryDay, 28);
        assert.match(salaryDayRes.body.data.user.nextExpectedSalaryDate, /^\d{4}-\d{2}-\d{2}$/);
    });

    it('supports forgot-password, reset-password, and change-password flows', async () => {
        const forgot = await apiRequest('/api/auth/forgot-password', {
            method: 'POST',
            body: { email: testEmail },
        });
        assert.equal(forgot.status, 200);
        assert.equal(capturedEmails.length, 3);

        const resetCode = extractSixDigitCode(capturedEmails[2].text);

        const reset = await apiRequest('/api/auth/reset-password', {
            method: 'POST',
            body: {
                email: testEmail,
                code: resetCode,
                newPassword: 'NewPassword456',
                confirmPassword: 'NewPassword456',
            },
        });
        assert.equal(reset.status, 200);

        const oldLogin = await apiRequest('/api/auth/login', {
            method: 'POST',
            body: { email: testEmail, password: 'Password123' },
        });
        assert.equal(oldLogin.status, 401);

        const newLogin = await apiRequest('/api/auth/login', {
            method: 'POST',
            body: { email: testEmail, password: 'NewPassword456' },
        });
        assert.equal(newLogin.status, 200);
        accessToken = newLogin.body.data.token;

        const wrongCurrent = await apiRequest('/api/profile/change-password', {
            method: 'POST',
            token: accessToken,
            body: {
                currentPassword: 'WrongPassword1',
                newPassword: 'FinalPassword789',
                confirmPassword: 'FinalPassword789',
            },
        });
        assert.equal(wrongCurrent.status, 401);

        const changed = await apiRequest('/api/profile/change-password', {
            method: 'POST',
            token: accessToken,
            body: {
                currentPassword: 'NewPassword456',
                newPassword: 'FinalPassword789',
                confirmPassword: 'FinalPassword789',
            },
        });
        assert.equal(changed.status, 200);
    });

    it('enforces KYC and Admin authorization middleware guards', () => {
        const unverifiedUserReq = {
            user: { id: 'u1', role: 'user', emailVerified: true, kycStatus: 'not_started' },
        };

        assert.throws(() => requireKycApproved(unverifiedUserReq, {}, () => {}), {
            statusCode: 403,
            code: 'KYC_REQUIRED',
        });

        assert.throws(() => requireAdmin(unverifiedUserReq, {}, () => {}), {
            statusCode: 403,
            code: 'ADMIN_REQUIRED',
        });

        let kycPassed = false;
        requireKycApproved(
            { user: { id: 'u2', role: 'user', emailVerified: true, kycStatus: 'approved' } },
            {},
            () => {
                kycPassed = true;
            }
        );
        assert.equal(kycPassed, true);

        let adminPassed = false;
        requireAdmin(
            { user: { id: 'a1', role: 'admin', emailVerified: true, kycStatus: 'approved' } },
            {},
            () => {
                adminPassed = true;
            }
        );
        assert.equal(adminPassed, true);
    });
});
