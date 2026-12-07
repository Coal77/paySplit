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
import {
    setPaystackClientForTest,
    clearPaystackCachesForTest,
    verifyPaystackWebhookSignature,
} from '../src/services/paystackService.js';

const testId = crypto.randomBytes(6).toString('hex');
const primaryEmail = `phase3.primary.${testId}@example.com`;
const fallbackEmail = `phase3.fallback.${testId}@example.com`;
const capturedEmails = [];
const paystackCalls = [];

let server;
let baseUrl;
let primaryToken;
let primaryUserId;
let fallbackToken;
let fallbackUserId;
let simulateDva403 = false;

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
    await pool.query('DELETE FROM split_rules WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM wallets WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM beneficiaries WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM salary_accounts WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM notifications WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM notification_preferences WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM verification_tokens WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM audit_logs WHERE actor_user_id = $1', [userId]);
    await pool.query('DELETE FROM users WHERE id = $1', [userId]);
}

describe('Phase 3 — Paystack Sandbox, Salary Account, Wallets & Beneficiaries', () => {
    before(async () => {
        setEmailTransportForTest(async (email) => {
            capturedEmails.push(email);
            return { delivered: true, provider: 'test-capture' };
        });

        clearPaystackCachesForTest();
        setPaystackClientForTest(async ({ method, path, query, body }) => {
            paystackCalls.push({ method, path, query, body });

            if (method === 'GET' && path === '/bank') {
                return {
                    status: true,
                    data: [
                        { code: '057', name: 'Zenith Bank', slug: 'zenith-bank', type: 'nuban', currency: 'NGN', active: true },
                        { code: '058', name: 'Guaranty Trust Bank', slug: 'guaranty-trust-bank', type: 'nuban', currency: 'NGN', active: true },
                        { code: '044', name: 'Access Bank', slug: 'access-bank', type: 'nuban', currency: 'NGN', active: true },
                    ],
                };
            }

            if (method === 'GET' && path === '/bank/resolve') {
                if (query?.account_number === '9999999999') {
                    throw new AppError(400, 'PAYMENT_PROVIDER_VALIDATION_ERROR', 'Could not resolve account name.');
                }
                return {
                    status: true,
                    data: {
                        account_number: query.account_number,
                        account_name: `RESOLVED ${query.account_number}`,
                        bank_id: 24,
                    },
                };
            }

            if (method === 'POST' && path === '/customer') {
                const suffix = crypto.createHash('sha1').update(body.email).digest('hex').slice(0, 10);
                return {
                    status: true,
                    data: {
                        customer_code: `CUS_${suffix}`,
                        email: body.email,
                    },
                };
            }

            if (method === 'POST' && path === '/dedicated_account') {
                if (simulateDva403) {
                    throw new AppError(
                        502,
                        'PAYMENT_PROVIDER_FEATURE_UNAVAILABLE',
                        'Dedicated NUBAN is not available for your business',
                        { providerStatus: 403 }
                    );
                }
                const digits = String(Date.now()).slice(-8);
                return {
                    status: true,
                    data: {
                        id: `dva_${testId}`,
                        account_number: `88${digits}`,
                        account_name: 'PAYSPLIT/ADA LOVELACE',
                        currency: 'NGN',
                        active: true,
                        bank: {
                            id: 20,
                            name: 'Wema Bank',
                            slug: 'wema-bank',
                        },
                    },
                };
            }

            if (method === 'POST' && path === '/transferrecipient') {
                const bankName = body.bank_code === '057' ? 'Zenith Bank' : 'Guaranty Trust Bank';
                const rcpId = crypto.randomBytes(4).toString('hex');
                return {
                    status: true,
                    data: {
                        recipient_code: `RCP_${rcpId}`,
                        name: body.name,
                        currency: 'NGN',
                        active: true,
                        details: {
                            account_number: body.account_number,
                            bank_code: body.bank_code,
                            bank_name: bankName,
                        },
                    },
                };
            }

            throw new Error(`Unexpected Paystack test request: ${method} ${path}`);
        });

        server = http.createServer(app);
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        const { port } = server.address();
        baseUrl = `http://127.0.0.1:${port}`;

        const primary = await registerAndVerifyUser(primaryEmail, 'Ada', 'Lovelace');
        primaryToken = primary.token;
        primaryUserId = primary.userId;

        const fallback = await registerAndVerifyUser(fallbackEmail, 'Grace', 'Hopper');
        fallbackToken = fallback.token;
        fallbackUserId = fallback.userId;
    });

    after(async () => {
        setEmailTransportForTest(null);
        setPaystackClientForTest(null);
        clearPaystackCachesForTest();

        if (server) {
            await new Promise((resolve) => server.close(resolve));
        }

        await cleanupUser(primaryUserId);
        await cleanupUser(fallbackUserId);
        await pool.end();
    });

    describe('Salary Collection Account (FR-06, FR-07)', () => {
        it('returns null salaryAccount and blocks provisioning before KYC approval', async () => {
            const getRes = await apiRequest('/api/salary-account', { token: primaryToken });
            assert.equal(getRes.status, 200);
            assert.equal(getRes.body.data.salaryAccount, null);
            assert.equal(getRes.body.data.canProvision, false);

            const provRes = await apiRequest('/api/salary-account/provision', {
                method: 'POST',
                token: primaryToken,
            });
            assert.equal(provRes.status, 403);
            assert.equal(provRes.body.code, 'KYC_REQUIRED');
        });

        it('provisions a Paystack DVA + paired ledger account once KYC is approved and is idempotent', async () => {
            await pool.query(`UPDATE users SET kyc_status = 'approved' WHERE id = $1`, [primaryUserId]);

            const callsBefore = paystackCalls.length;
            const prov1 = await apiRequest('/api/salary-account/provision', {
                method: 'POST',
                token: primaryToken,
            });
            assert.equal(prov1.status, 201);
            assert.equal(prov1.body.data.salaryAccount.provider, 'paystack');
            assert.equal(prov1.body.data.salaryAccount.bankName, 'Wema Bank');
            assert.equal(prov1.body.data.salaryAccount.status, 'active');
            assert.equal(prov1.body.data.salaryAccount.availableBalanceKobo, 0);
            assert.equal(prov1.body.data.salaryAccount.isSandboxFallback, false);

            // Verify paired ledger_accounts row exists
            const { rows: laRows } = await pool.query(
                `SELECT account_type, normal_balance FROM ledger_accounts WHERE salary_account_id = $1`,
                [prov1.body.data.salaryAccount.id]
            );
            assert.equal(laRows.length, 1);
            assert.equal(laRows[0].account_type, 'salary_collection');
            assert.equal(laRows[0].normal_balance, 'credit');

            // Verify idempotency: second call returns 200 without calling Paystack again
            const callsAfterFirst = paystackCalls.length;
            assert.ok(callsAfterFirst > callsBefore);

            const prov2 = await apiRequest('/api/salary-account/provision', {
                method: 'POST',
                token: primaryToken,
            });
            assert.equal(prov2.status, 200);
            assert.equal(prov2.body.data.salaryAccount.id, prov1.body.data.salaryAccount.id);
            assert.equal(paystackCalls.length, callsAfterFirst);
        });

        it('falls back to a Paystack-customer-anchored sandbox DVA when Paystack Starter returns 403', async () => {
            await pool.query(`UPDATE users SET kyc_status = 'approved' WHERE id = $1`, [fallbackUserId]);
            simulateDva403 = true;

            try {
                const prov = await apiRequest('/api/salary-account/provision', {
                    method: 'POST',
                    token: fallbackToken,
                });
                assert.equal(prov.status, 201);
                assert.equal(prov.body.data.salaryAccount.provider, 'paystack_sandbox_dva');
                assert.equal(prov.body.data.salaryAccount.isSandboxFallback, true);
                assert.equal(prov.body.data.salaryAccount.bankName, 'Paystack Test Bank (Sandbox)');
                assert.match(prov.body.data.salaryAccount.providerCustomerCode, /^CUS_/);
                assert.match(prov.body.data.salaryAccount.accountNumber, /^99\d{8}$/);
            } finally {
                simulateDva403 = false;
            }
        });
    });

    describe('Wallets CRUD & Ledger Integration (FR-09, FR-10)', () => {
        let fundedWalletId;
        let emptyWalletId;

        it('creates wallets with paired ledger accounts and validates categories/targets', async () => {
            const badCat = await apiRequest('/api/wallets', {
                method: 'POST',
                token: primaryToken,
                body: { name: 'Bad', category: 'Gambling' },
            });
            assert.equal(badCat.status, 400);

            const badTarget = await apiRequest('/api/wallets', {
                method: 'POST',
                token: primaryToken,
                body: { name: 'Zero Target', category: 'Savings', targetAmountKobo: 0 },
            });
            assert.equal(badTarget.status, 400);

            const create1 = await apiRequest('/api/wallets', {
                method: 'POST',
                token: primaryToken,
                body: {
                    name: 'Emergency Cushion',
                    category: 'emergency', // lowercase -> normalized to Emergency
                    targetAmountKobo: 100_000_00, // ₦100,000
                    description: '6 months expenses',
                    accentColor: '#0f766e',
                },
            });
            assert.equal(create1.status, 201);
            assert.equal(create1.body.data.wallet.category, 'Emergency');
            assert.equal(create1.body.data.wallet.availableBalanceKobo, 0);
            assert.equal(create1.body.data.wallet.targetProgressPercent, 0);
            fundedWalletId = create1.body.data.wallet.id;

            const create2 = await apiRequest('/api/wallets', {
                method: 'POST',
                token: primaryToken,
                body: {
                    name: 'Temp Wallet',
                    category: 'Other',
                },
            });
            assert.equal(create2.status, 201);
            assert.equal(create2.body.data.wallet.targetAmountKobo, null);
            assert.equal(create2.body.data.wallet.targetProgressPercent, null);
            emptyWalletId = create2.body.data.wallet.id;
        });

        it('computes authoritative ledger balance, target progress, and blocks deleting non-empty wallet', async () => {
            const { rows: laRows } = await pool.query(
                `SELECT id FROM ledger_accounts WHERE wallet_id = $1`,
                [fundedWalletId]
            );
            assert.equal(laRows.length, 1);
            const walletLedgerId = laRows[0].id;

            const { rows: inflowRows } = await pool.query(
                `SELECT id FROM ledger_accounts WHERE account_type = 'external_inflow' AND currency = 'NGN'`
            );
            const inflowLedgerId = inflowRows[0].id;

            // Insert a balanced completed wallet_allocation transaction of ₦25,000 (2,500,000 kobo)
            const { rows: txRows } = await pool.query(
                `
                INSERT INTO ledger_transactions (
                    reference, user_id, tx_type, status, amount_kobo, currency, description, idempotency_key
                )
                VALUES ($1, $2, 'wallet_allocation', 'completed', 2500000, 'NGN', 'Test allocation', $3)
                RETURNING id
                `,
                [`REF-${testId}-1`, primaryUserId, `idem-${testId}-1`]
            );
            const txId = txRows[0].id;
            await pool.query(
                `
                INSERT INTO ledger_entries (transaction_id, ledger_account_id, direction, amount_kobo)
                VALUES ($1, $2, 'debit', 2500000), ($1, $3, 'credit', 2500000)
                `,
                [txId, inflowLedgerId, walletLedgerId]
            );

            const detail = await apiRequest(`/api/wallets/${fundedWalletId}`, { token: primaryToken });
            assert.equal(detail.status, 200);
            assert.equal(detail.body.data.wallet.availableBalanceKobo, 2_500_000);
            assert.equal(detail.body.data.wallet.totalAllocatedKobo, 2_500_000);
            assert.equal(detail.body.data.wallet.targetProgressPercent, 25);
            assert.equal(detail.body.data.wallet.recentActivity.length, 1);

            // Blocking archive of non-empty wallet (FR-09)
            const delBlocked = await apiRequest(`/api/wallets/${fundedWalletId}`, {
                method: 'DELETE',
                token: primaryToken,
            });
            assert.equal(delBlocked.status, 409);
            assert.equal(delBlocked.body.code, 'WALLET_NOT_EMPTY');
        });

        it('updates wallet fields (including clearing target) and archives empty wallets', async () => {
            const patchRes = await apiRequest(`/api/wallets/${fundedWalletId}`, {
                method: 'PATCH',
                token: primaryToken,
                body: {
                    name: 'Emergency Fund',
                    targetAmountKobo: null,
                },
            });
            assert.equal(patchRes.status, 200);
            assert.equal(patchRes.body.data.wallet.name, 'Emergency Fund');
            assert.equal(patchRes.body.data.wallet.targetAmountKobo, null);
            assert.equal(patchRes.body.data.wallet.targetProgressPercent, null);

            const delEmpty = await apiRequest(`/api/wallets/${emptyWalletId}`, {
                method: 'DELETE',
                token: primaryToken,
            });
            assert.equal(delEmpty.status, 200);

            const listRes = await apiRequest('/api/wallets', { token: primaryToken });
            assert.equal(listRes.status, 200);
            assert.equal(listRes.body.data.wallets.length, 1);
            assert.equal(listRes.body.data.wallets[0].id, fundedWalletId);
        });
    });

    describe('Banks & Beneficiaries CRUD (FR-12, FR-13)', () => {
        let beneficiaryId;

        it('lists banks with search filter and resolves valid bank account numbers', async () => {
            const list1 = await apiRequest('/api/banks?search=zenith', { token: primaryToken });
            assert.equal(list1.status, 200);
            assert.equal(list1.body.data.banks.length, 1);
            assert.equal(list1.body.data.banks[0].code, '057');

            const resolveOk = await apiRequest('/api/banks/resolve', {
                method: 'POST',
                token: primaryToken,
                body: { bankCode: '057', accountNumber: '1000000001' },
            });
            assert.equal(resolveOk.status, 200);
            assert.equal(resolveOk.body.data.account.accountName, 'RESOLVED 1000000001');
            assert.equal(resolveOk.body.data.account.bankName, 'Zenith Bank');

            const resolveBad = await apiRequest('/api/banks/resolve', {
                method: 'POST',
                token: primaryToken,
                body: { bankCode: '057', accountNumber: '12345' },
            });
            assert.equal(resolveBad.status, 400);
            assert.equal(resolveBad.body.code, 'VALIDATION_ERROR');
        });

        it('creates a beneficiary with Paystack recipient code, masks account number, and prevents duplicates', async () => {
            const createRes = await apiRequest('/api/beneficiaries', {
                method: 'POST',
                token: primaryToken,
                body: {
                    name: 'Mum',
                    category: 'family',
                    bankCode: '057',
                    accountNumber: '1000000001',
                    accountName: 'MAMA ADA',
                    narration: 'Monthly allowance',
                },
            });
            assert.equal(createRes.status, 201);
            const b = createRes.body.data.beneficiary;
            assert.equal(b.category, 'Family');
            assert.equal(b.bankName, 'Zenith Bank');
            assert.equal(b.accountNumberMasked, '******0001');
            assert.equal(b.accountNumberLast4, '0001');
            assert.equal(b.recipientReady, true);
            assert.equal(b.accountNumber, undefined); // never expose full account number by default
            beneficiaryId = b.id;

            // Duplicate active beneficiary rejected with 409
            const dupRes = await apiRequest('/api/beneficiaries', {
                method: 'POST',
                token: primaryToken,
                body: {
                    name: 'Mum Duplicate',
                    category: 'Family',
                    bankCode: '057',
                    accountNumber: '1000000001',
                    accountName: 'MAMA ADA',
                },
            });
            assert.equal(dupRes.status, 409);
            assert.equal(dupRes.body.code, 'BENEFICIARY_ALREADY_EXISTS');
        });

        it('revalidates with Paystack when bank/account details change and allows re-adding after archive', async () => {
            const { rows: beforeRows } = await pool.query(
                `SELECT provider_recipient_code FROM beneficiaries WHERE id = $1`,
                [beneficiaryId]
            );
            const oldRecipientCode = beforeRows[0].provider_recipient_code;

            // Update bank details -> triggers re-validation and new Paystack recipient code
            const patchRes = await apiRequest(`/api/beneficiaries/${beneficiaryId}`, {
                method: 'PATCH',
                token: primaryToken,
                body: {
                    bankCode: '058',
                    accountNumber: '2000000002',
                },
            });
            assert.equal(patchRes.status, 200);
            assert.equal(patchRes.body.data.beneficiary.bankName, 'Guaranty Trust Bank');
            assert.equal(patchRes.body.data.beneficiary.accountNumberMasked, '******0002');

            const { rows: afterRows } = await pool.query(
                `SELECT provider_recipient_code FROM beneficiaries WHERE id = $1`,
                [beneficiaryId]
            );
            assert.notEqual(afterRows[0].provider_recipient_code, oldRecipientCode);

            // Archive beneficiary
            const delRes = await apiRequest(`/api/beneficiaries/${beneficiaryId}`, {
                method: 'DELETE',
                token: primaryToken,
            });
            assert.equal(delRes.status, 200);

            // Verify detail now returns 404
            const detailAfterDel = await apiRequest(`/api/beneficiaries/${beneficiaryId}`, {
                token: primaryToken,
            });
            assert.equal(detailAfterDel.status, 404);

            // Re-adding the same archived bank/account works cleanly (partial unique index)
            const reAdd = await apiRequest('/api/beneficiaries', {
                method: 'POST',
                token: primaryToken,
                body: {
                    name: 'Mum Again',
                    category: 'Family',
                    bankCode: '058',
                    accountNumber: '2000000002',
                    accountName: 'MAMA ADA',
                },
            });
            assert.equal(reAdd.status, 201);
        });
    });

    describe('Paystack Webhook Signature Verification', () => {
        it('validates HMAC-SHA512 webhook signatures accurately', () => {
            const prevKey = process.env.PAYSTACK_SECRET_KEY;
            process.env.PAYSTACK_SECRET_KEY = 'sk_test_webhook_secret_key';
            try {
                const payload = JSON.stringify({ event: 'charge.success', data: { amount: 500000 } });
                const validSig = crypto
                    .createHmac('sha512', process.env.PAYSTACK_SECRET_KEY)
                    .update(payload)
                    .digest('hex');

                assert.equal(verifyPaystackWebhookSignature(payload, validSig), true);
                assert.equal(verifyPaystackWebhookSignature(payload, 'invalid_signature'), false);
                assert.equal(verifyPaystackWebhookSignature(`${payload} `, validSig), false);
            } finally {
                if (prevKey === undefined) {
                    delete process.env.PAYSTACK_SECRET_KEY;
                } else {
                    process.env.PAYSTACK_SECRET_KEY = prevKey;
                }
            }
        });
    });
});
