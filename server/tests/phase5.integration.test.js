process.env.NODE_ENV = 'test';
import 'dotenv/config';

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import app from '../src/app.js';
import pool from '../src/config/db.js';
import { setEmailTransportForTest } from '../src/services/emailService.js';
import {
    setPaystackClientForTest,
    clearPaystackCachesForTest,
} from '../src/services/paystackService.js';

const testId = crypto.randomBytes(6).toString('hex');
const adminEmail = `phase5.admin.${testId}@example.com`;
const customerEmail = `phase5.customer.${testId}@example.com`;
const pendingUserEmail = `phase5.pending.${testId}@example.com`;
const capturedEmails = [];

let server;
let baseUrl;
let adminUser;
let customerUser;
let pendingUser;

function extractSixDigitCode(text) {
    const match = text.match(/\b(\d{6})\b/);
    assert.ok(match, `Expected a 6-digit code in email body: ${text}`);
    return match[1];
}

async function apiRequest(path, { method = 'GET', body, token, headers: extraHeaders = {} } = {}) {
    const headers = { 'Content-Type': 'application/json', ...extraHeaders };
    if (token) {
        headers.Authorization = `Bearer ${token}`;
    }

    const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
        return { status: res.status, headers: res.headers, body: await res.json() };
    }

    const arrayBuf = await res.arrayBuffer();
    return { status: res.status, headers: res.headers, buffer: Buffer.from(arrayBuf) };
}

async function registerAndVerifyUser(email, firstName, lastName, { role = 'user', kycStatus = 'not_started' } = {}) {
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

    const userId = verify.body.data.user.id;
    let token = verify.body.data.token;

    await pool.query(
        `
        UPDATE users
        SET role = $1, country = 'NG', phone_number = '+2348012345678', kyc_status = $2, expected_salary_day = 25
        WHERE id = $3
        `,
        [role, kycStatus, userId]
    );

    if (role === 'admin') {
        const login = await apiRequest('/api/auth/login', {
            method: 'POST',
            body: { email, password: 'Password123' },
        });
        assert.equal(login.status, 200);
        token = login.body.data.token;
    }

    return { userId, token, email };
}

async function cleanupUser(userId) {
    if (!userId) return;
    await pool.query('DELETE FROM transfers WHERE user_id = $1', [userId]);
    await pool.query(
        `DELETE FROM split_execution_items WHERE split_execution_id IN (SELECT id FROM split_executions WHERE user_id = $1)`,
        [userId]
    );
    await pool.query('DELETE FROM split_executions WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM salary_payments WHERE user_id = $1', [userId]);
    await pool.query(
        `DELETE FROM ledger_entries WHERE transaction_id IN (SELECT id FROM ledger_transactions WHERE user_id = $1)`,
        [userId]
    );
    await pool.query('DELETE FROM ledger_transactions WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM ledger_accounts WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM split_rules WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM wallets WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM beneficiaries WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM salary_accounts WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM kyc_submissions WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM notifications WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM notification_preferences WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM verification_tokens WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM audit_logs WHERE actor_user_id = $1', [userId]);
    await pool.query('DELETE FROM users WHERE id = $1', [userId]);
}

describe('Phase 5 — Dashboard, Transactions, Receipts, Statements & Admin API', () => {
    let walletId;
    let beneficiaryId;
    let payinSalaryPaymentId;

    before(async () => {
        setEmailTransportForTest(async (email) => {
            capturedEmails.push(email);
            return { delivered: true, provider: 'test-capture' };
        });

        clearPaystackCachesForTest();
        const suffix4 = String(crypto.randomInt(1000, 9999));

        setPaystackClientForTest(async ({ method, path, query, body }) => {
            if (method === 'GET' && path === '/bank') {
                return {
                    status: true,
                    data: [{ code: '058', name: 'GTBank', slug: 'gtbank', currency: 'NGN', active: true }],
                };
            }
            if (method === 'GET' && path === '/bank/resolve') {
                return {
                    status: true,
                    data: { account_number: query.account_number, account_name: 'LANDLORD LTD', bank_id: 9 },
                };
            }
            if (method === 'POST' && path === '/customer') {
                return {
                    status: true,
                    data: { customer_code: `CUS_p5_${testId}`, email: body.email },
                };
            }
            if (method === 'POST' && path === '/dedicated_account') {
                return {
                    status: true,
                    data: {
                        id: 88101,
                        account_number: `825678${suffix4}`,
                        account_name: 'PAYSPLIT/ZAINAB YUSUF',
                        currency: 'NGN',
                        active: true,
                        bank: { name: 'Wema Bank', id: 20 },
                    },
                };
            }
            if (method === 'POST' && path === '/transferrecipient') {
                return {
                    status: true,
                    data: {
                        recipient_code: `RCP_p5_${testId}`,
                        name: body.name,
                        currency: 'NGN',
                        active: true,
                        details: {
                            account_number: body.account_number,
                            bank_code: body.bank_code,
                            bank_name: 'GTBank',
                        },
                    },
                };
            }
            if (method === 'POST' && path === '/transfer') {
                return {
                    status: true,
                    data: {
                        transfer_code: `TRF_p5_${crypto.randomBytes(3).toString('hex')}`,
                        reference: body.reference,
                        amount: body.amount,
                        currency: 'NGN',
                        status: 'success',
                    },
                };
            }
            throw new Error(`Unexpected Paystack call: ${method} ${path}`);
        });

        server = http.createServer(app);
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        const { port } = server.address();
        baseUrl = `http://127.0.0.1:${port}`;

        adminUser = await registerAndVerifyUser(adminEmail, 'Ops', 'Admin', {
            role: 'admin',
            kycStatus: 'approved',
        });
        customerUser = await registerAndVerifyUser(customerEmail, 'Zainab', 'Yusuf', {
            role: 'user',
            kycStatus: 'approved',
        });
        pendingUser = await registerAndVerifyUser(pendingUserEmail, 'Liam', 'Clark', {
            role: 'user',
            kycStatus: 'pending_review',
        });

        // Seed a pending_review KYC submission for pendingUser so admin can review it
        await pool.query(
            `
            INSERT INTO kyc_submissions (
                user_id, country, id_type, id_last4, id_hash, provider,
                provider_reference, identity_status, liveness_status, overall_status
            )
            VALUES ($1, 'GB', 'passport', '8899', $2, 'dojah', $3, 'verified', 'verified', 'pending_review')
            `,
            [pendingUser.userId, `hash_${testId}`, `intl_passport_${testId}`]
        );
    });

    after(async () => {
        setPaystackClientForTest(null);
        setEmailTransportForTest(null);
        if (server) {
            await new Promise((resolve) => server.close(resolve));
        }
        await cleanupUser(customerUser?.userId);
        await cleanupUser(pendingUser?.userId);
        await cleanupUser(adminUser?.userId);
        await pool.end();
    });

    it('enforces admin RBAC, exposes user eligibility, and allows admin KYC review', async () => {
        // Customer cannot access admin API
        const blocked = await apiRequest('/api/admin/overview', { token: customerUser.token });
        assert.equal(blocked.status, 403);
        assert.equal(blocked.body.code, 'ADMIN_REQUIRED');

        // Provision salary account & setup destinations + rules for customerUser
        const prov = await apiRequest('/api/salary-account/provision', {
            method: 'POST',
            token: customerUser.token,
        });
        assert.equal(prov.status, 201);

        const wRes = await apiRequest('/api/wallets', {
            method: 'POST',
            token: customerUser.token,
            body: { name: 'Travel Fund', category: 'Travel', targetAmountKobo: 20_000_000 },
        });
        const bRes = await apiRequest('/api/beneficiaries', {
            method: 'POST',
            token: customerUser.token,
            body: {
                name: 'Landlord',
                category: 'Rent',
                bankCode: '058',
                accountNumber: '0987654321',
            },
        });
        walletId = wRes.body.data.wallet.id;
        beneficiaryId = bRes.body.data.beneficiary.id;

        await apiRequest('/api/split-rules', {
            method: 'POST',
            token: customerUser.token,
            body: {
                name: 'Travel 20%',
                destinationType: 'wallet',
                destinationId: walletId,
                ruleType: 'percentage',
                percentage: 20,
                priority: 1,
                status: 'active',
            },
        });
        await apiRequest('/api/split-rules', {
            method: 'POST',
            token: customerUser.token,
            body: {
                name: 'Rent 150k',
                destinationType: 'beneficiary',
                destinationId: beneficiaryId,
                ruleType: 'fixed',
                fixedAmountKobo: 15_000_000,
                priority: 2,
                status: 'active',
            },
        });

        // Admin lists users and checks eligibility flags
        const usersRes = await apiRequest(`/api/admin/users?search=${testId}`, {
            token: adminUser.token,
        });
        assert.equal(usersRes.status, 200);
        const foundCustomer = usersRes.body.data.users.find((u) => u.id === customerUser.userId);
        const foundPending = usersRes.body.data.users.find((u) => u.id === pendingUser.userId);
        assert.equal(foundCustomer.isEligibleForPayIn, true);
        assert.equal(foundPending.isEligibleForPayIn, false);
        assert.ok(foundPending.ineligibilityReason.includes('pending_review'));

        // Admin pay-in to ineligible user must fail
        const blockedPayIn = await apiRequest('/api/admin/salary-payins', {
            method: 'POST',
            token: adminUser.token,
            body: { userId: pendingUser.userId, amountKobo: 10_000_000 },
        });
        assert.equal(blockedPayIn.status, 400);
        assert.equal(blockedPayIn.body.code, 'USER_NOT_ELIGIBLE_FOR_PAYIN');

        // Admin approves pendingUser's international KYC
        const reviewRes = await apiRequest(`/api/admin/users/${pendingUser.userId}/kyc`, {
            method: 'PATCH',
            token: adminUser.token,
            body: { decision: 'approve' },
        });
        assert.equal(reviewRes.status, 200);
        assert.equal(reviewRes.body.data.kycStatus, 'approved');
        assert.ok(
            capturedEmails.some((e) => e.to === pendingUserEmail && e.subject.includes('APPROVED'))
        );
    });

    it('runs admin-initiated salary pay-in through the live split engine and reconciles admin + customer dashboards', async () => {
        const payInKey = `adm_run_${testId}`;
        const payInRes = await apiRequest('/api/admin/salary-payins', {
            method: 'POST',
            token: adminUser.token,
            headers: { 'Idempotency-Key': payInKey },
            body: {
                userId: customerUser.userId,
                amountKobo: 50_000_000, // ₦500,000
                note: 'Assessment end-to-end salary test',
            },
        });
        assert.equal(payInRes.status, 201);
        assert.equal(payInRes.body.data.isSandboxTestRun, true);
        assert.equal(payInRes.body.data.salaryPayment.source, 'admin_test');
        assert.equal(payInRes.body.data.splitExecution.status, 'successful');
        // 20% of 50M = 10M to Travel wallet; 15M to Landlord beneficiary; 25M remaining!
        assert.equal(payInRes.body.data.splitExecution.allocatedWalletsKobo, 10_000_000);
        assert.equal(payInRes.body.data.splitExecution.allocatedBeneficiariesKobo, 15_000_000);
        assert.equal(payInRes.body.data.splitExecution.remainingKobo, 25_000_000);
        payinSalaryPaymentId = payInRes.body.data.salaryPayment.id;

        // Replay with same Idempotency-Key returns 200 without duplicating pay-in
        const dupPayIn = await apiRequest('/api/admin/salary-payins', {
            method: 'POST',
            token: adminUser.token,
            headers: { 'Idempotency-Key': payInKey },
            body: {
                userId: customerUser.userId,
                amountKobo: 50_000_000,
            },
        });
        assert.equal(dupPayIn.status, 200);
        assert.equal(dupPayIn.body.data.created, false);

        // Customer dashboard aggregates reconcile accurately (no double-counting internal allocations)
        const dashRes = await apiRequest('/api/dashboard?period=this_month', {
            token: customerUser.token,
        });
        assert.equal(dashRes.status, 200);
        const dash = dashRes.body.data;
        assert.equal(dash.summary.salaryReceivedKobo, 50_000_000);
        assert.equal(dash.summary.allocatedToWalletsKobo, 10_000_000);
        assert.equal(dash.summary.allocatedToBeneficiariesKobo, 15_000_000);
        assert.equal(dash.summary.totalAllocatedKobo, 25_000_000);
        assert.equal(dash.summary.totalWalletBalanceKobo, 10_000_000);
        assert.equal(dash.summary.remainingSalaryKobo, 25_000_000);
        assert.equal(dash.runNow.available, true);
        assert.equal(dash.expectedSchedule.isEstimate, true);
        assert.equal(dash.onboarding.prompt, null);

        // Admin overview, user detail, salary transactions, and pay-in history
        const [overviewRes, userDetailRes, salDetailRes, payInsListRes] = await Promise.all([
            apiRequest('/api/admin/overview', { token: adminUser.token }),
            apiRequest(`/api/admin/users/${customerUser.userId}`, { token: adminUser.token }),
            apiRequest(`/api/admin/salary-transactions/${payinSalaryPaymentId}`, {
                token: adminUser.token,
            }),
            apiRequest(`/api/admin/salary-payins?userId=${customerUser.userId}`, {
                token: adminUser.token,
            }),
        ]);
        assert.equal(overviewRes.status, 200);
        assert.ok(overviewRes.body.data.metrics.totalConfirmedSalaryPaidKobo >= 50_000_000);
        assert.equal(userDetailRes.status, 200);
        assert.equal(userDetailRes.body.data.wallets.length, 1);
        assert.equal(userDetailRes.body.data.beneficiaries.length, 1);
        assert.equal(userDetailRes.body.data.splitRules.length, 2);
        assert.equal(salDetailRes.status, 200);
        assert.equal(salDetailRes.body.data.splitExecution.items.length, 2);
        assert.equal(payInsListRes.status, 200);
        assert.equal(payInsListRes.body.data.payins.length, 1);

        // Guard: Admin test pay-ins MUST be hard-blocked when live Paystack keys (sk_live_...) are active
        const prevKey = process.env.PAYSTACK_SECRET_KEY;
        process.env.PAYSTACK_SECRET_KEY = 'sk_live_simulated_production_key';
        try {
            const blockedLiveRes = await apiRequest('/api/admin/salary-payins', {
                method: 'POST',
                token: adminUser.token,
                body: { userId: customerUser.userId, amountKobo: 10_000_000 },
            });
            assert.equal(blockedLiveRes.status, 403);
            assert.equal(blockedLiveRes.body.code, 'ADMIN_TEST_PAYIN_DISABLED_IN_LIVE_MODE');
        } finally {
            if (prevKey === undefined) {
                delete process.env.PAYSTACK_SECRET_KEY;
            } else {
                process.env.PAYSTACK_SECRET_KEY = prevKey;
            }
        }
    });

    it('provides filtered transaction history, JSON & PDF receipts, CSV & PDF statements, and admin profile/audit logs', async () => {
        // List all transactions for customer
        const txList = await apiRequest('/api/transactions', { token: customerUser.token });
        assert.equal(txList.status, 200);
        assert.equal(txList.body.data.transactions.length, 3);

        // Filter by walletId
        const walletTxs = await apiRequest(`/api/transactions?walletId=${walletId}`, {
            token: customerUser.token,
        });
        assert.equal(walletTxs.status, 200);
        assert.equal(walletTxs.body.data.transactions.length, 1);
        assert.equal(walletTxs.body.data.transactions[0].txType, 'wallet_allocation');

        // Filter by beneficiaryId
        const benTxs = await apiRequest(`/api/transactions?beneficiaryId=${beneficiaryId}`, {
            token: customerUser.token,
        });
        assert.equal(benTxs.status, 200);
        assert.equal(benTxs.body.data.transactions.length, 1);
        const benTx = benTxs.body.data.transactions[0];
        assert.equal(benTx.txType, 'beneficiary_transfer');
        assert.equal(benTx.receiptAvailable, true);

        // Inspect single transaction detail + ledger entries
        const txDetail = await apiRequest(`/api/transactions/${benTx.id}`, {
            token: customerUser.token,
        });
        assert.equal(txDetail.status, 200);
        assert.equal(txDetail.body.data.transaction.ledgerEntries.length, 2);

        // JSON receipt
        const jsonReceipt = await apiRequest(`/api/transactions/${benTx.id}/receipt`, {
            token: customerUser.token,
        });
        assert.equal(jsonReceipt.status, 200);
        assert.equal(jsonReceipt.body.data.receipt.reference, benTx.reference);
        assert.equal(jsonReceipt.body.data.receipt.amountKobo, 15_000_000);

        // PDF receipt
        const pdfReceipt = await apiRequest(`/api/transactions/${benTx.id}/receipt?format=pdf`, {
            token: customerUser.token,
        });
        assert.equal(pdfReceipt.status, 200);
        assert.ok(pdfReceipt.headers.get('content-type').includes('application/pdf'));
        assert.equal(pdfReceipt.buffer.subarray(0, 5).toString('utf8'), '%PDF-');

        // CSV statement
        const csvStmt = await apiRequest('/api/transactions/statement?format=csv', {
            token: customerUser.token,
        });
        assert.equal(csvStmt.status, 200);
        assert.ok(csvStmt.headers.get('content-type').includes('text/csv'));
        const csvText = csvStmt.buffer.toString('utf8');
        assert.ok(csvText.includes('PaySplit Account Statement'));
        assert.ok(csvText.includes(benTx.reference));
        assert.ok(csvText.includes('500,000.00'));

        // PDF statement
        const pdfStmt = await apiRequest('/api/transactions/statement?format=pdf', {
            token: customerUser.token,
        });
        assert.equal(pdfStmt.status, 200);
        assert.ok(pdfStmt.headers.get('content-type').includes('application/pdf'));
        assert.equal(pdfStmt.buffer.subarray(0, 5).toString('utf8'), '%PDF-');

        // Admin profile update & audit log check
        const admProfileRes = await apiRequest('/api/admin/profile', {
            method: 'PATCH',
            token: adminUser.token,
            body: { firstName: 'Lead', lastName: 'Admin' },
        });
        assert.equal(admProfileRes.status, 200);
        assert.equal(admProfileRes.body.data.user.firstName, 'Lead');

        const logsRes = await apiRequest('/api/admin/audit-logs?action=admin.', {
            token: adminUser.token,
        });
        assert.equal(logsRes.status, 200);
        const actions = logsRes.body.data.logs.map((l) => l.action);
        assert.ok(actions.includes('admin.salary_payin_initiated'));
        assert.ok(actions.includes('admin.kyc_approved'));
    });
});
