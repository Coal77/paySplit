process.env.NODE_ENV = 'test';
import 'dotenv/config';

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import app from '../src/app.js';
import pool from '../src/config/db.js';
import { AppError } from '../src/utils/AppError.js';
import { setEmailTransportForTest } from '../src/services/emailService.js';
import { setDojahClientForTest } from '../src/services/dojahService.js';
import {
    setPaystackClientForTest,
    clearPaystackCachesForTest,
} from '../src/services/paystackService.js';

const testId = crypto.randomBytes(6).toString('hex');
const ngBvnEmail = `kyc.ng.bvn.${testId}@example.com`;
const ngNinEmail = `kyc.ng.nin.${testId}@example.com`;
const intlEmail = `kyc.intl.${testId}@example.com`;

const SAMPLE_PNG_BASE64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const SAMPLE_PNG_DATA_URI = `data:image/png;base64,${SAMPLE_PNG_BASE64}`;

// Unique 11-digit test IDs per test run to prevent cross-run collisions
const suffix4 = String(crypto.randomInt(1000, 9999));
const VALID_BVN = `2212345${suffix4}`;
const INVALID_BVN = `2200000${suffix4}`;
const VALID_NIN = `7012345${suffix4}`;

const capturedEmails = [];
const dojahCalls = [];
let nextLivenessMode = 'pass';
let simulateDojahUnavailable = false;

let server;
let baseUrl;
let ngBvnUser;
let ngNinUser;
let intlUser;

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

async function registerAndVerifyUser(email, firstName, lastName) {
    const reg = await apiRequest('/api/auth/register', {
        method: 'POST',
        body: {
            firstName,
            lastName,
            email,
            password: 'Password123',
            confirmPassword: 'Password123',
        },
    });
    assert.equal(reg.status, 201);

    const emailMsg = capturedEmails.find((e) => e.to === email);
    assert.ok(emailMsg, 'Expected verification email to be captured');
    const code = extractSixDigitCode(emailMsg.text);

    const verify = await apiRequest('/api/auth/verify-email', {
        method: 'POST',
        body: { email, code },
    });
    assert.equal(verify.status, 200);

    return {
        token: verify.body.data.token,
        userId: verify.body.data.user.id,
        email,
    };
}

async function cleanupUser(userId) {
    if (!userId) return;
    await pool.query(
        `DELETE FROM ledger_entries WHERE transaction_id IN (SELECT id FROM ledger_transactions WHERE user_id = $1)`,
        [userId]
    );
    await pool.query('DELETE FROM transfers WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM ledger_transactions WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM ledger_accounts WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM salary_accounts WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM kyc_submissions WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM notifications WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM notification_preferences WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM verification_tokens WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM audit_logs WHERE actor_user_id = $1', [userId]);
    await pool.query('DELETE FROM users WHERE id = $1', [userId]);
}

describe('Phase 2C — Dojah Sandbox KYC Verification & Liveness', () => {
    before(async () => {
        setEmailTransportForTest(async (email) => {
            capturedEmails.push(email);
            return { delivered: true, provider: 'test-capture' };
        });

        clearPaystackCachesForTest();
        setPaystackClientForTest(async ({ method, path }) => {
            if (method === 'POST' && path === '/customer') {
                return {
                    status: true,
                    data: {
                        customer_code: `CUS_kyc_${testId}`,
                        email: ngBvnEmail,
                    },
                };
            }
            if (method === 'POST' && path === '/dedicated_account') {
                return {
                    status: true,
                    data: {
                        id: 55101,
                        account_number: `801234${suffix4}`,
                        account_name: 'PAYSPLIT/ADA OKAFOR',
                        currency: 'NGN',
                        active: true,
                        bank: { name: 'Wema Bank', id: 20 },
                    },
                };
            }
            throw new Error(`Unexpected Paystack call: ${method} ${path}`);
        });

        setDojahClientForTest(async ({ method, path, query, body }) => {
            dojahCalls.push({ method, path, query, body });

            if (simulateDojahUnavailable) {
                throw new AppError(
                    502,
                    'KYC_PROVIDER_UNAVAILABLE',
                    'Unable to reach the identity verification provider.'
                );
            }

            if (method === 'GET' && path === '/api/v1/kyc/bvn/full') {
                if (query?.bvn === INVALID_BVN) {
                    throw new AppError(
                        400,
                        'KYC_VERIFICATION_FAILED',
                        'BVN record not found.'
                    );
                }
                return {
                    entity: {
                        bvn: query.bvn,
                        first_name: 'Ada',
                        last_name: 'Okafor',
                        middle_name: 'Ngozi',
                        date_of_birth: '1996-04-12',
                        phone_number1: '08012345678',
                        gender: 'Female',
                        image: 'HUGE_RAW_BASE64_BIOMETRIC_PHOTO_SHOULD_NOT_BE_STORED',
                        customer: 'same-sandbox-customer-uuid',
                    },
                };
            }

            if (method === 'GET' && path === '/api/v1/kyc/nin') {
                return {
                    entity: {
                        first_name: 'Chidi',
                        last_name: 'Eze',
                        middle_name: 'Kelechi',
                        date_of_birth: '1994-09-21',
                        phone_number: '08098765432',
                        gender: 'Male',
                        photo: 'HUGE_RAW_BASE64_NIN_PHOTO_SHOULD_NOT_BE_STORED',
                        customer: 'same-sandbox-customer-uuid',
                    },
                };
            }

            if (method === 'POST' && path === '/api/v1/ml/liveness') {
                assert.ok(body?.image && !body.image.startsWith('data:'), 'Expected stripped base64 image');
                if (nextLivenessMode === 'fail') {
                    return {
                        entity: {
                            face: { face_detected: true, multiface_detected: false },
                            liveness: { liveness_check: false, liveness_probability: 18 },
                        },
                    };
                }
                return {
                    entity: {
                        face: { face_detected: true, multiface_detected: false },
                        liveness: { liveness_check: true, liveness_probability: 97 },
                    },
                };
            }

            throw new Error(`Unexpected Dojah call: ${method} ${path}`);
        });

        server = http.createServer(app);
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        const { port } = server.address();
        baseUrl = `http://127.0.0.1:${port}`;

        ngBvnUser = await registerAndVerifyUser(ngBvnEmail, 'Ada', 'Okafor');
        ngNinUser = await registerAndVerifyUser(ngNinEmail, 'Chidi', 'Eze');
        intlUser = await registerAndVerifyUser(intlEmail, 'Alex', 'Morgan');
    });

    after(async () => {
        setDojahClientForTest(null);
        setPaystackClientForTest(null);
        setEmailTransportForTest(null);
        if (server) {
            await new Promise((resolve) => server.close(resolve));
        }
        await cleanupUser(ngBvnUser?.userId);
        await cleanupUser(ngNinUser?.userId);
        await cleanupUser(intlUser?.userId);
        await pool.end();
    });

    it('guards KYC endpoints until profile setup and identity verification are completed', async () => {
        const statusRes = await apiRequest('/api/kyc/status', { token: ngBvnUser.token });
        assert.equal(statusRes.status, 200);
        assert.equal(statusRes.body.data.kycStatus, 'not_started');
        assert.equal(statusRes.body.data.profileCompleted, false);
        assert.equal(statusRes.body.data.submission, null);

        const idBeforeProfile = await apiRequest('/api/kyc/identity', {
            method: 'POST',
            token: ngBvnUser.token,
            body: { idType: 'bvn', idNumber: VALID_BVN },
        });
        assert.equal(idBeforeProfile.status, 400);
        assert.equal(idBeforeProfile.body.code, 'PROFILE_INCOMPLETE');

        const liveBeforeId = await apiRequest('/api/kyc/liveness', {
            method: 'POST',
            token: ngBvnUser.token,
            body: { image: SAMPLE_PNG_BASE64 },
        });
        assert.equal(liveBeforeId.status, 400);
        assert.equal(liveBeforeId.body.code, 'KYC_IDENTITY_REQUIRED');
    });

    it('completes Nigeria BVN verification, handles failed+retried liveness without re-submitting BVN, and unlocks salary account', async () => {
        // 1. Complete Nigerian profile
        const profileRes = await apiRequest('/api/profile', {
            method: 'PATCH',
            token: ngBvnUser.token,
            body: { country: 'NG', phoneNumber: '08012345678' },
        });
        assert.equal(profileRes.status, 200);

        const statusRes = await apiRequest('/api/kyc/status', { token: ngBvnUser.token });
        assert.equal(statusRes.status, 200);
        assert.equal(statusRes.body.data.requirements.flow, 'nigeria');
        assert.deepEqual(statusRes.body.data.requirements.allowedIdTypes, ['bvn', 'nin']);

        // 2. Reject invalid BVN format locally
        const badFormat = await apiRequest('/api/kyc/identity', {
            method: 'POST',
            token: ngBvnUser.token,
            body: { idType: 'bvn', idNumber: '12345' },
        });
        assert.equal(badFormat.status, 400);
        assert.equal(badFormat.body.code, 'VALIDATION_ERROR');

        // 3. Transient provider outage does NOT corrupt kyc_status
        simulateDojahUnavailable = true;
        const outageRes = await apiRequest('/api/kyc/identity', {
            method: 'POST',
            token: ngBvnUser.token,
            body: { idType: 'bvn', idNumber: VALID_BVN },
        });
        simulateDojahUnavailable = false;
        assert.equal(outageRes.status, 502);
        assert.equal(outageRes.body.code, 'KYC_PROVIDER_UNAVAILABLE');

        const statusAfterOutage = await apiRequest('/api/kyc/status', { token: ngBvnUser.token });
        assert.equal(statusAfterOutage.body.data.kycStatus, 'not_started');

        // 4. Provider rejects invalid BVN -> action_required + notification
        const rejectedBvn = await apiRequest('/api/kyc/identity', {
            method: 'POST',
            token: ngBvnUser.token,
            body: { idType: 'bvn', idNumber: INVALID_BVN },
        });
        assert.equal(rejectedBvn.status, 400);
        assert.equal(rejectedBvn.body.code, 'KYC_VERIFICATION_FAILED');
        assert.equal(rejectedBvn.body.details.kycStatus, 'action_required');
        assert.equal(rejectedBvn.body.details.submission.identityStatus, 'failed');

        // 5. Submit valid BVN -> in_progress, masked ID, raw BVN & biometric photo NOT stored
        const validBvnRes = await apiRequest('/api/kyc/identity', {
            method: 'POST',
            token: ngBvnUser.token,
            body: { idType: 'bvn', idNumber: VALID_BVN },
        });
        assert.equal(validBvnRes.status, 200);
        assert.equal(validBvnRes.body.data.kycStatus, 'in_progress');
        assert.equal(validBvnRes.body.data.submission.identityStatus, 'verified');
        assert.equal(validBvnRes.body.data.submission.livenessStatus, 'not_started');
        assert.equal(validBvnRes.body.data.submission.maskedId, `*******${suffix4}`);
        assert.equal(validBvnRes.body.data.canPerformFinancialActions, false);

        const dbSub = await pool.query(
            `SELECT id_hash, id_last4, provider_metadata FROM kyc_submissions WHERE id = $1`,
            [validBvnRes.body.data.submission.id]
        );
        assert.equal(dbSub.rows[0].id_last4, suffix4);
        assert.notEqual(dbSub.rows[0].id_hash, VALID_BVN);
        assert.ok(
            !JSON.stringify(dbSub.rows[0].provider_metadata).includes('HUGE_RAW_BASE64'),
            'Raw biometric photo should not be persisted in provider_metadata'
        );

        // Salary account provisioning is still blocked until liveness passes
        const blockedProvision = await apiRequest('/api/salary-account/provision', {
            method: 'POST',
            token: ngBvnUser.token,
        });
        assert.equal(blockedProvision.status, 403);
        assert.equal(blockedProvision.body.code, 'KYC_REQUIRED');

        // 6. First liveness attempt fails -> action_required, identity stays verified for resume
        nextLivenessMode = 'fail';
        const failLiveRes = await apiRequest('/api/kyc/liveness', {
            method: 'POST',
            token: ngBvnUser.token,
            body: { image: SAMPLE_PNG_DATA_URI },
        });
        assert.equal(failLiveRes.status, 422);
        assert.equal(failLiveRes.body.code, 'KYC_LIVENESS_FAILED');
        assert.equal(failLiveRes.body.details.kycStatus, 'action_required');
        assert.equal(failLiveRes.body.details.submission.identityStatus, 'verified');
        assert.equal(failLiveRes.body.details.submission.livenessStatus, 'failed');

        // 7. Retry liveness WITHOUT repeating BVN -> approved!
        nextLivenessMode = 'pass';
        const passLiveRes = await apiRequest('/api/kyc/liveness', {
            method: 'POST',
            token: ngBvnUser.token,
            body: { image: SAMPLE_PNG_DATA_URI },
        });
        assert.equal(passLiveRes.status, 200);
        assert.equal(passLiveRes.body.data.kycStatus, 'approved');
        assert.equal(passLiveRes.body.data.canPerformFinancialActions, true);
        assert.equal(passLiveRes.body.data.submission.livenessStatus, 'verified');
        assert.equal(passLiveRes.body.data.submission.overallStatus, 'approved');
        assert.equal(passLiveRes.body.data.submission.livenessProbability, 97);
        assert.ok(passLiveRes.body.data.submission.verifiedAt);

        // Verify approval email + in-app notification + audit log were recorded
        const approvalEmail = capturedEmails.find(
            (e) => e.to === ngBvnEmail && e.subject.includes('APPROVED')
        );
        assert.ok(approvalEmail, 'Expected mandatory KYC approval email');

        const { rows: auditRows } = await pool.query(
            `SELECT action FROM audit_logs WHERE actor_user_id = $1 AND action LIKE 'kyc.%'`,
            [ngBvnUser.userId]
        );
        const actions = auditRows.map((r) => r.action);
        assert.ok(actions.includes('kyc.identity_verified'));
        assert.ok(actions.includes('kyc.liveness_failed'));
        assert.ok(actions.includes('kyc.approved'));

        // Re-submitting after approval is rejected
        const resubmitAfterApprove = await apiRequest('/api/kyc/identity', {
            method: 'POST',
            token: ngBvnUser.token,
            body: { idType: 'bvn', idNumber: VALID_BVN },
        });
        assert.equal(resubmitAfterApprove.status, 409);
        assert.equal(resubmitAfterApprove.body.code, 'KYC_ALREADY_APPROVED');

        // Salary account provisioning is now unlocked!
        const provisionRes = await apiRequest('/api/salary-account/provision', {
            method: 'POST',
            token: ngBvnUser.token,
        });
        assert.equal(provisionRes.status, 201);
        assert.equal(provisionRes.body.data.salaryAccount.accountNumber, `801234${suffix4}`);
    });

    it('blocks duplicate approved ID reuse across accounts and approves Nigeria NIN flow', async () => {
        await apiRequest('/api/profile', {
            method: 'PATCH',
            token: ngNinUser.token,
            body: { country: 'NG', phoneNumber: '08098765432' },
        });

        // Reusing User 1's already-approved BVN must be blocked
        const callsBefore = dojahCalls.length;
        const dupRes = await apiRequest('/api/kyc/identity', {
            method: 'POST',
            token: ngNinUser.token,
            body: { idType: 'bvn', idNumber: VALID_BVN },
        });
        assert.equal(dupRes.status, 409);
        assert.equal(dupRes.body.code, 'KYC_ID_ALREADY_USED');
        assert.equal(dojahCalls.length, callsBefore, 'Should reject duplicate ID before calling Dojah');

        // Verify via NIN instead
        const ninRes = await apiRequest('/api/kyc/identity', {
            method: 'POST',
            token: ngNinUser.token,
            body: { idType: 'nin', idNumber: VALID_NIN },
        });
        assert.equal(ninRes.status, 200);
        assert.equal(ninRes.body.data.submission.idType, 'nin');
        assert.equal(ninRes.body.data.kycStatus, 'in_progress');

        nextLivenessMode = 'pass';
        const liveRes = await apiRequest('/api/kyc/liveness', {
            method: 'POST',
            token: ngNinUser.token,
            body: { image: SAMPLE_PNG_BASE64 },
        });
        assert.equal(liveRes.status, 200);
        assert.equal(liveRes.body.data.kycStatus, 'approved');
        assert.equal(liveRes.body.data.canPerformFinancialActions, true);
    });

    it('handles international document verification + liveness as pending_review rather than auto-approved', async () => {
        const profileRes = await apiRequest('/api/profile', {
            method: 'PATCH',
            token: intlUser.token,
            body: { country: 'GB', phoneNumber: '+447911123456' },
        });
        assert.equal(profileRes.status, 200);

        const statusRes = await apiRequest('/api/kyc/status', { token: intlUser.token });
        assert.equal(statusRes.status, 200);
        assert.equal(statusRes.body.data.requirements.flow, 'international');
        assert.deepEqual(statusRes.body.data.requirements.allowedIdTypes, [
            'passport',
            'national_id',
            'drivers_license',
        ]);

        // Reject Nigeria-only idType for GB user
        const wrongType = await apiRequest('/api/kyc/identity', {
            method: 'POST',
            token: intlUser.token,
            body: { idType: 'bvn', idNumber: VALID_BVN },
        });
        assert.equal(wrongType.status, 400);
        assert.equal(wrongType.body.code, 'VALIDATION_ERROR');

        // Submit valid international passport details
        const idRes = await apiRequest('/api/kyc/identity', {
            method: 'POST',
            token: intlUser.token,
            body: {
                idType: 'passport',
                idNumber: `GB-${suffix4}-99`,
                dateOfBirth: '1992-07-15',
                address: '221B Baker Street, London',
            },
        });
        assert.equal(idRes.status, 200);
        assert.equal(idRes.body.data.kycStatus, 'in_progress');
        assert.equal(idRes.body.data.submission.maskedId, '****4-99'.replace('4', suffix4.slice(-1)));

        // Pass liveness -> pending_review (cannot provision salary account until reviewed)
        nextLivenessMode = 'pass';
        const liveRes = await apiRequest('/api/kyc/liveness', {
            method: 'POST',
            token: intlUser.token,
            body: { image: SAMPLE_PNG_BASE64 },
        });
        assert.equal(liveRes.status, 200);
        assert.equal(liveRes.body.data.kycStatus, 'pending_review');
        assert.equal(liveRes.body.data.canPerformFinancialActions, false);

        const blockedProvision = await apiRequest('/api/salary-account/provision', {
            method: 'POST',
            token: intlUser.token,
        });
        assert.equal(blockedProvision.status, 403);
        assert.equal(blockedProvision.body.code, 'KYC_REQUIRED');

        // Resubmitting while pending_review is blocked
        const blockedResubmit = await apiRequest('/api/kyc/identity', {
            method: 'POST',
            token: intlUser.token,
            body: {
                idType: 'passport',
                idNumber: `GB-${suffix4}-99`,
                dateOfBirth: '1992-07-15',
                address: '221B Baker Street, London',
            },
        });
        assert.equal(blockedResubmit.status, 409);
        assert.equal(blockedResubmit.body.code, 'KYC_PENDING_REVIEW');
    });
});
