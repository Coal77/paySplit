process.env.NODE_ENV = 'test';
import 'dotenv/config';

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import app from '../src/app.js';
import pool from '../src/config/db.js';
import { signAccessToken } from '../src/utils/tokens.js';
import {
    escapeHtml,
    formatKoboToNaira,
    maskAccountNumber,
    setEmailTransportForTest,
    sendSalaryReceivedEmail,
    sendKycResultEmail,
} from '../src/services/emailService.js';
import { dispatchNotification } from '../src/services/notificationService.js';

const testId = crypto.randomBytes(6).toString('hex');
const testEmail = `notif.test.${testId}@example.com`;
const capturedEmails = [];

let server;
let baseUrl;
let userId;
let token;

async function apiRequest(path, { method = 'GET', body } = {}) {
    const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    const json = await res.json();
    return { status: res.status, body: json };
}

describe('Email Templates, Preferences & Deduplicated Notifications (Step 2B)', () => {
    before(async () => {
        setEmailTransportForTest(async (email) => {
            capturedEmails.push(email);
            return { delivered: true, provider: 'test-capture' };
        });

        const passwordHash = await bcrypt.hash('Password123', 10);
        const { rows } = await pool.query(
            `
            INSERT INTO users (first_name, last_name, email, password_hash, email_verified)
            VALUES ('Tunde', 'Bakare', $1, $2, TRUE)
            RETURNING id, role
            `,
            [testEmail, passwordHash]
        );
        userId = rows[0].id;
        token = signAccessToken(rows[0]);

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

        if (userId) {
            await pool.query('DELETE FROM notifications WHERE user_id = $1', [userId]);
            await pool.query('DELETE FROM notification_preferences WHERE user_id = $1', [userId]);
            await pool.query('DELETE FROM users WHERE id = $1', [userId]);
        }

        await pool.end();
    });

    it('escapes HTML, formats kobo to Naira, and masks account numbers safely', () => {
        assert.equal(escapeHtml('<script>alert("x")</script>'), '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
        assert.equal(formatKoboToNaira(60000000), 'NGN 600,000.00');
        assert.equal(maskAccountNumber('1029384756'), '******4756');
        assert.equal(maskAccountNumber('1234'), '****');
    });

    it('returns default notification preferences and updates optional toggles', async () => {
        const initial = await apiRequest('/api/notifications/preferences');
        assert.equal(initial.status, 200);
        assert.equal(initial.body.data.preferences.emailSalaryReceived, true);
        assert.equal(initial.body.data.preferences.inAppEnabled, true);
        assert.ok(Array.isArray(initial.body.data.mandatoryNotices));

        const updated = await apiRequest('/api/notifications/preferences', {
            method: 'PATCH',
            body: { emailSalaryReceived: false },
        });
        assert.equal(updated.status, 200);
        assert.equal(updated.body.data.preferences.emailSalaryReceived, false);
        assert.equal(updated.body.data.preferences.emailFailedTransfer, true);
    });

    it('respects optional email preferences while still delivering mandatory notifications', async () => {
        const beforeCount = capturedEmails.length;

        // emailSalaryReceived was disabled above, so email should be skipped while in-app still records.
        const optionalRes = await dispatchNotification({
            userId,
            eventType: 'salary_received',
            eventKey: `salary:${testId}:1`,
            title: 'Salary Received',
            message: 'NGN 600,000.00 received.',
            mandatory: false,
            sendEmailFn: () =>
                sendSalaryReceivedEmail({
                    to: testEmail,
                    firstName: 'Tunde',
                    amountKobo: 60000000,
                    reference: 'SAL-001',
                    accountNumber: '1029384756',
                }),
        });
        assert.equal(optionalRes.inAppCreated, true);
        assert.equal(optionalRes.emailSent, false);
        assert.equal(optionalRes.emailSkipped, true);
        assert.equal(capturedEmails.length, beforeCount);

        // Mandatory KYC update must send regardless of optional toggles.
        const mandatoryRes = await dispatchNotification({
            userId,
            eventType: 'kyc_result',
            eventKey: `kyc:${testId}:approved`,
            title: 'Identity Approved',
            message: 'Your KYC verification has been approved.',
            mandatory: true,
            sendEmailFn: () =>
                sendKycResultEmail({
                    to: testEmail,
                    firstName: 'Tunde',
                    status: 'approved',
                    nextStep: 'Your salary account is ready.',
                }),
        });
        assert.equal(mandatoryRes.inAppCreated, true);
        assert.equal(mandatoryRes.emailSent, true);
        assert.equal(capturedEmails.length, beforeCount + 1);
    });

    it('deduplicates repeated events by eventKey so duplicate emails are never sent', async () => {
        await apiRequest('/api/notifications/preferences', {
            method: 'PATCH',
            body: { emailSalaryReceived: true },
        });

        const beforeCount = capturedEmails.length;
        const eventKey = `salary:${testId}:dedup`;

        const first = await dispatchNotification({
            userId,
            eventType: 'salary_received',
            eventKey,
            title: 'Salary Received',
            message: 'NGN 500,000.00 received.',
            sendEmailFn: () =>
                sendSalaryReceivedEmail({
                    to: testEmail,
                    firstName: 'Tunde',
                    amountKobo: 50000000,
                    reference: 'SAL-DEDUP',
                    accountNumber: '1029384756',
                }),
        });
        assert.equal(first.inAppCreated, true);
        assert.equal(first.emailSent, true);
        assert.equal(capturedEmails.length, beforeCount + 1);
        assert.match(capturedEmails[capturedEmails.length - 1].text, /\*\*\*\*\*\*4756/);

        // Replay the exact same event (e.g. duplicate provider webhook).
        const duplicate = await dispatchNotification({
            userId,
            eventType: 'salary_received',
            eventKey,
            title: 'Salary Received',
            message: 'NGN 500,000.00 received.',
            sendEmailFn: () =>
                sendSalaryReceivedEmail({
                    to: testEmail,
                    firstName: 'Tunde',
                    amountKobo: 50000000,
                    reference: 'SAL-DEDUP',
                    accountNumber: '1029384756',
                }),
        });
        assert.equal(duplicate.inAppCreated, false);
        assert.equal(duplicate.emailSent, false);
        assert.equal(duplicate.emailSkipped, true);
        assert.equal(capturedEmails.length, beforeCount + 1);
    });

    it('lists in-app notifications and marks individual or all notifications as read', async () => {
        const listRes = await apiRequest('/api/notifications');
        assert.equal(listRes.status, 200);
        assert.equal(listRes.body.data.unreadCount, 3);
        assert.equal(listRes.body.data.notifications.length, 3);

        const firstId = listRes.body.data.notifications[0].id;
        const markOne = await apiRequest(`/api/notifications/${firstId}/read`, {
            method: 'PATCH',
        });
        assert.equal(markOne.status, 200);
        assert.equal(markOne.body.data.notification.isRead, true);

        const afterOne = await apiRequest('/api/notifications?unreadOnly=true');
        assert.equal(afterOne.status, 200);
        assert.equal(afterOne.body.data.unreadCount, 2);
        assert.equal(afterOne.body.data.notifications.length, 2);

        const markAll = await apiRequest('/api/notifications/read-all', {
            method: 'PATCH',
        });
        assert.equal(markAll.status, 200);
        assert.equal(markAll.body.data.updatedCount, 2);

        const afterAll = await apiRequest('/api/notifications?unreadOnly=true');
        assert.equal(afterAll.body.data.unreadCount, 0);

        const missing = await apiRequest(
            `/api/notifications/${crypto.randomUUID()}/read`,
            { method: 'PATCH' }
        );
        assert.equal(missing.status, 404);
    });
});
