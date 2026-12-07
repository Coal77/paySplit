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
} from '../src/services/paystackService.js';
import { verifyTransactionBalanced } from '../src/services/ledgerService.js';
import {
    calculateRuleRequestedAmountKobo,
    computeOverallSplitStatus,
} from '../src/services/splitExecutionService.js';

const testId = crypto.randomBytes(6).toString('hex');
const mainEmail = `phase4.main.${testId}@example.com`;
const unverifiedEmail = `phase4.unverified.${testId}@example.com`;
const capturedEmails = [];

let server;
let baseUrl;
let mainUser;
let unverifiedUser;

let transferBehavior = 'success'; // 'success' | 'timeout' | 'processing' | 'fail'
let verifyBehavior = 'failed'; // 'failed' | 'success'
let webhookSecretForTest;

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

    const json = await res.json();
    return { status: res.status, body: json };
}

async function sendSignedPaystackWebhook(payloadObj, { invalidSignature = false } = {}) {
    const rawBody = JSON.stringify(payloadObj);
    const signature = invalidSignature
        ? 'deadbeef00000000'
        : crypto.createHmac('sha512', webhookSecretForTest).update(rawBody).digest('hex');

    const res = await fetch(`${baseUrl}/api/webhooks/paystack`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-paystack-signature': signature,
        },
        body: rawBody,
    });

    const json = await res.json();
    return { status: res.status, body: json };
}

async function registerAndVerifyUser(email, firstName, lastName, { approveKyc = false } = {}) {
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
    const token = verify.body.data.token;

    if (approveKyc) {
        await pool.query(
            `UPDATE users SET country = 'NG', phone_number = '+2348012345678', kyc_status = 'approved' WHERE id = $1`,
            [userId]
        );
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
    await pool.query('DELETE FROM notifications WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM notification_preferences WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM verification_tokens WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM audit_logs WHERE actor_user_id = $1', [userId]);
    await pool.query('DELETE FROM users WHERE id = $1', [userId]);
}

describe('Phase 4 — Unit Tests: Split Calculation & Status Rules', () => {
    it('calculates fixed and percentage allocations from original salary using floor rounding', () => {
        assert.equal(
            calculateRuleRequestedAmountKobo({ ruleType: 'fixed', fixedAmountKobo: 500_000 }, 60_000_000),
            500_000
        );
        // 10% of ₦600,000 (60,000,000 kobo) = ₦60,000 (6,000,000 kobo)
        assert.equal(
            calculateRuleRequestedAmountKobo({ ruleType: 'percentage', percentage: 10 }, 60_000_000),
            6_000_000
        );
        // 33.33% of 10,000 kobo = 3,333 kobo (floored; 3x = 9,999 <= 10,000)
        assert.equal(
            calculateRuleRequestedAmountKobo({ ruleType: 'percentage', percentage: 33.33 }, 10_000),
            3_333
        );
        // 33.33% of 100 kobo = 33 kobo
        assert.equal(
            calculateRuleRequestedAmountKobo({ ruleType: 'percentage', percentage: 33.33 }, 100),
            33
        );
    });

    it('computes overall split execution status per PRD FR-19', () => {
        assert.equal(
            computeOverallSplitStatus([{ status: 'successful' }, { status: 'successful' }]),
            'successful'
        );
        assert.equal(
            computeOverallSplitStatus([
                { status: 'successful' },
                { status: 'skipped_insufficient_funds' },
            ]),
            'partially_completed'
        );
        assert.equal(
            computeOverallSplitStatus([{ status: 'successful' }, { status: 'pending' }]),
            'pending'
        );
        assert.equal(
            computeOverallSplitStatus([
                { status: 'skipped_insufficient_funds' },
                { status: 'failed' },
            ]),
            'failed'
        );
    });
});

describe('Phase 4 — Double-Entry Ledger, Split Rules, Execution Engine & Webhooks', () => {
    let salaryAccountNumber;
    let emergencyWalletId;
    let rentWalletId;
    let hugeWalletId;
    let mumBeneficiaryId;

    before(async () => {
        if (!process.env.PAYSTACK_SECRET_KEY?.trim()) {
            process.env.PAYSTACK_SECRET_KEY = 'sk_test_phase4_secret_key_for_webhooks';
        }
        webhookSecretForTest = process.env.PAYSTACK_SECRET_KEY.trim();

        setEmailTransportForTest(async (email) => {
            capturedEmails.push(email);
            return { delivered: true, provider: 'test-capture' };
        });

        clearPaystackCachesForTest();
        const suffix4 = String(crypto.randomInt(1000, 9999));
        salaryAccountNumber = `814567${suffix4}`;

        setPaystackClientForTest(async ({ method, path, query, body }) => {
            if (method === 'GET' && path === '/bank') {
                return {
                    status: true,
                    data: [{ code: '057', name: 'Zenith Bank', slug: 'zenith-bank', currency: 'NGN', active: true }],
                };
            }
            if (method === 'GET' && path === '/bank/resolve') {
                return {
                    status: true,
                    data: { account_number: query.account_number, account_name: 'MUM OKAFOR', bank_id: 20 },
                };
            }
            if (method === 'POST' && path === '/customer') {
                return {
                    status: true,
                    data: { customer_code: `CUS_p4_${testId}`, email: body.email },
                };
            }
            if (method === 'POST' && path === '/dedicated_account') {
                return {
                    status: true,
                    data: {
                        id: 77101,
                        account_number: salaryAccountNumber,
                        account_name: 'PAYSPLIT/KEMI ADE',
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
                        recipient_code: `RCP_p4_${testId}`,
                        name: body.name,
                        currency: 'NGN',
                        active: true,
                        details: {
                            account_number: body.account_number,
                            bank_code: body.bank_code,
                            bank_name: 'Zenith Bank',
                        },
                    },
                };
            }
            if (method === 'POST' && path === '/transfer') {
                if (transferBehavior === 'timeout') {
                    throw new AppError(
                        502,
                        'PAYMENT_PROVIDER_UNAVAILABLE',
                        'Paystack transfer request timed out.'
                    );
                }
                if (transferBehavior === 'fail') {
                    throw new AppError(
                        400,
                        'PAYMENT_PROVIDER_VALIDATION_ERROR',
                        'Recipient bank rejected transfer.'
                    );
                }
                return {
                    status: true,
                    data: {
                        transfer_code: `TRF_${crypto.randomBytes(4).toString('hex')}`,
                        reference: body.reference,
                        amount: body.amount,
                        currency: 'NGN',
                        status: transferBehavior === 'processing' ? 'pending' : 'success',
                    },
                };
            }
            if (method === 'GET' && path.startsWith('/transfer/verify/')) {
                const ref = decodeURIComponent(path.replace('/transfer/verify/', ''));
                return {
                    status: true,
                    data: {
                        transfer_code: 'TRF_reconciled_01',
                        reference: ref,
                        status: verifyBehavior,
                        failures: verifyBehavior === 'failed' ? 'Provider timed out before debiting' : null,
                    },
                };
            }
            throw new Error(`Unexpected Paystack call: ${method} ${path}`);
        });

        server = http.createServer(app);
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        const { port } = server.address();
        baseUrl = `http://127.0.0.1:${port}`;

        mainUser = await registerAndVerifyUser(mainEmail, 'Kemi', 'Ade', { approveKyc: true });
        unverifiedUser = await registerAndVerifyUser(unverifiedEmail, 'Tunde', 'Bello', {
            approveKyc: false,
        });
    });

    after(async () => {
        setPaystackClientForTest(null);
        setEmailTransportForTest(null);
        if (server) {
            await new Promise((resolve) => server.close(resolve));
        }
        await cleanupUser(mainUser?.userId);
        await cleanupUser(unverifiedUser?.userId);
        await pool.end();
    });

    it('enforces KYC guard on split rule activation while allowing draft rules and one-rule-per-destination', async () => {
        const wRes = await apiRequest('/api/wallets', {
            method: 'POST',
            token: unverifiedUser.token,
            body: { name: 'Draft Savings', category: 'Savings' },
        });
        assert.equal(wRes.status, 201);
        const walletId = wRes.body.data.wallet.id;

        // Unverified user cannot create an ACTIVE rule
        const blockedActive = await apiRequest('/api/split-rules', {
            method: 'POST',
            token: unverifiedUser.token,
            body: {
                name: 'Blocked Active Rule',
                destinationType: 'wallet',
                destinationId: walletId,
                ruleType: 'percentage',
                percentage: 15,
                priority: 1,
                status: 'active',
            },
        });
        assert.equal(blockedActive.status, 403);
        assert.equal(blockedActive.body.code, 'KYC_REQUIRED');

        // Unverified user CAN save a DRAFT rule
        const draftRes = await apiRequest('/api/split-rules', {
            method: 'POST',
            token: unverifiedUser.token,
            body: {
                name: 'Draft Rule',
                destinationType: 'wallet',
                destinationId: walletId,
                ruleType: 'percentage',
                percentage: 15,
                priority: 1,
            },
        });
        assert.equal(draftRes.status, 201);
        assert.equal(draftRes.body.data.rule.status, 'draft');
        const ruleId = draftRes.body.data.rule.id;

        // Second rule for the same wallet is rejected with existingRuleId
        const dupRule = await apiRequest('/api/split-rules', {
            method: 'POST',
            token: unverifiedUser.token,
            body: {
                name: 'Duplicate Wallet Rule',
                destinationType: 'wallet',
                destinationId: walletId,
                ruleType: 'fixed',
                fixedAmountKobo: 500_000,
                priority: 2,
            },
        });
        assert.equal(dupRule.status, 409);
        assert.equal(dupRule.body.code, 'SPLIT_RULE_DESTINATION_EXISTS');
        assert.equal(dupRule.body.details.existingRuleId, ruleId);

        // Soft-deleting frees the destination for a new rule
        const delRes = await apiRequest(`/api/split-rules/${ruleId}`, {
            method: 'DELETE',
            token: unverifiedUser.token,
        });
        assert.equal(delRes.status, 200);

        const recreated = await apiRequest('/api/split-rules', {
            method: 'POST',
            token: unverifiedUser.token,
            body: {
                name: 'Replacement Draft Rule',
                destinationType: 'wallet',
                destinationId: walletId,
                ruleType: 'fixed',
                fixedAmountKobo: 500_000,
                priority: 2,
            },
        });
        assert.equal(recreated.status, 201);
    });

    it('processes signed Paystack salary pay-in webhook with priority order, skipped insufficient funds, percentage-of-original-salary, idempotency, and balanced double-entry ledger', async () => {
        // 1. Provision salary account
        const prov = await apiRequest('/api/salary-account/provision', {
            method: 'POST',
            token: mainUser.token,
        });
        assert.equal(prov.status, 201);

        // 2. Create 3 wallets and 1 beneficiary
        const w1 = await apiRequest('/api/wallets', {
            method: 'POST',
            token: mainUser.token,
            body: { name: 'Emergency Fund', category: 'Emergency', targetAmountKobo: 10_000_000 },
        });
        const w2 = await apiRequest('/api/wallets', {
            method: 'POST',
            token: mainUser.token,
            body: { name: 'Rent Vault', category: 'Rent' },
        });
        const w3 = await apiRequest('/api/wallets', {
            method: 'POST',
            token: mainUser.token,
            body: { name: 'Huge Goal', category: 'Investment' },
        });
        const b1 = await apiRequest('/api/beneficiaries', {
            method: 'POST',
            token: mainUser.token,
            body: {
                name: 'Mum',
                category: 'Family',
                bankCode: '057',
                accountNumber: '0123456789',
                narration: 'Monthly family support',
            },
        });
        assert.equal(w1.status, 201);
        assert.equal(w2.status, 201);
        assert.equal(w3.status, 201);
        assert.equal(b1.status, 201);

        emergencyWalletId = w1.body.data.wallet.id;
        rentWalletId = w2.body.data.wallet.id;
        hugeWalletId = w3.body.data.wallet.id;
        mumBeneficiaryId = b1.body.data.beneficiary.id;

        // 3. Create 4 active split rules:
        //    - Priority 1 (created 1st): 10% -> Emergency Fund (6,000,000 kobo)
        //    - Priority 1 (created 2nd): Fixed 30,000,000 -> Rent Vault
        //    - Priority 2: Fixed 40,000,000 -> Huge Goal (will SKIP: only 24,000,000 left!)
        //    - Priority 3: 25% of ORIGINAL 60,000,000 (15,000,000) -> Mum Beneficiary
        const r1 = await apiRequest('/api/split-rules', {
            method: 'POST',
            token: mainUser.token,
            body: {
                name: 'Emergency 10%',
                destinationType: 'wallet',
                destinationId: emergencyWalletId,
                ruleType: 'percentage',
                percentage: 10,
                priority: 1,
                status: 'active',
            },
        });
        const r2 = await apiRequest('/api/split-rules', {
            method: 'POST',
            token: mainUser.token,
            body: {
                name: 'Rent Fixed',
                destinationType: 'wallet',
                destinationId: rentWalletId,
                ruleType: 'fixed',
                fixedAmountKobo: 30_000_000,
                priority: 1,
                status: 'active',
            },
        });
        const r3 = await apiRequest('/api/split-rules', {
            method: 'POST',
            token: mainUser.token,
            body: {
                name: 'Huge Goal Fixed',
                destinationType: 'wallet',
                destinationId: hugeWalletId,
                ruleType: 'fixed',
                fixedAmountKobo: 40_000_000,
                priority: 2,
                status: 'active',
            },
        });
        const r4 = await apiRequest('/api/split-rules', {
            method: 'POST',
            token: mainUser.token,
            body: {
                name: 'Mum 25%',
                destinationType: 'beneficiary',
                destinationId: mumBeneficiaryId,
                ruleType: 'percentage',
                percentage: 25,
                priority: 3,
                status: 'active',
            },
        });
        assert.equal(r1.status, 201);
        assert.equal(r2.status, 201);
        assert.equal(r3.status, 201);
        assert.equal(r4.status, 201);

        // 4. Reject unsigned/invalid webhook
        const salaryRef = `paystack_sal_${testId}_01`;
        const webhookPayload = {
            event: 'charge.success',
            data: {
                reference: salaryRef,
                amount: 60_000_000, // ₦600,000
                authorization: {
                    receiver_bank_account_number: salaryAccountNumber,
                },
            },
        };
        const badSig = await sendSignedPaystackWebhook(webhookPayload, { invalidSignature: true });
        assert.equal(badSig.status, 401);
        assert.equal(badSig.body.code, 'INVALID_WEBHOOK_SIGNATURE');

        // 5. Send valid signed Paystack webhook -> triggers automatic split
        transferBehavior = 'success';
        const hookRes = await sendSignedPaystackWebhook(webhookPayload);
        assert.equal(hookRes.status, 200);
        assert.equal(hookRes.body.data.handled, true);
        assert.equal(hookRes.body.data.duplicate, false);
        const executionId = hookRes.body.data.splitExecutionId;
        assert.ok(executionId, 'Expected automatic split execution ID');

        // 6. Inspect split execution breakdown
        const execDetail = await apiRequest(`/api/splits/${executionId}`, { token: mainUser.token });
        assert.equal(execDetail.status, 200);
        const exec = execDetail.body.data.execution;
        assert.equal(exec.triggerType, 'automatic');
        assert.equal(exec.baseAmountKobo, 60_000_000);
        assert.equal(exec.allocatedWalletsKobo, 36_000_000);
        assert.equal(exec.allocatedBeneficiariesKobo, 15_000_000);
        assert.equal(exec.remainingKobo, 9_000_000);
        assert.equal(exec.status, 'partially_completed');
        assert.equal(exec.items.length, 4);

        // Verify strict priority + tie-breaker order and exact amounts
        assert.equal(exec.items[0].ruleName, 'Emergency 10%');
        assert.equal(exec.items[0].status, 'successful');
        assert.equal(exec.items[0].actualAmountKobo, 6_000_000);

        assert.equal(exec.items[1].ruleName, 'Rent Fixed');
        assert.equal(exec.items[1].status, 'successful');
        assert.equal(exec.items[1].actualAmountKobo, 30_000_000);

        assert.equal(exec.items[2].ruleName, 'Huge Goal Fixed');
        assert.equal(exec.items[2].status, 'skipped_insufficient_funds');
        assert.equal(exec.items[2].requestedAmountKobo, 40_000_000);
        assert.equal(exec.items[2].availableBeforeKobo, 24_000_000);
        assert.equal(exec.items[2].actualAmountKobo, 0);

        assert.equal(exec.items[3].ruleName, 'Mum 25%');
        assert.equal(exec.items[3].status, 'successful');
        assert.equal(exec.items[3].requestedAmountKobo, 15_000_000); // 25% of original 60M!
        assert.equal(exec.items[3].actualAmountKobo, 15_000_000);

        // 7. Duplicate webhook with same reference must be idempotent (no double credit or split)
        const dupHook = await sendSignedPaystackWebhook(webhookPayload);
        assert.equal(dupHook.status, 200);
        assert.equal(dupHook.body.data.duplicate, true);
        assert.equal(dupHook.body.data.splitExecutionId, executionId);

        // 8. Verify authoritative ledger balances across salary account and wallets
        const saRes = await apiRequest('/api/salary-account', { token: mainUser.token });
        assert.equal(saRes.body.data.salaryAccount.availableBalanceKobo, 9_000_000);

        const emWallet = await apiRequest(`/api/wallets/${emergencyWalletId}`, { token: mainUser.token });
        assert.equal(emWallet.body.data.wallet.availableBalanceKobo, 6_000_000);
        assert.equal(emWallet.body.data.wallet.targetProgressPercent, 60);

        // 9. Verify every single double-entry ledger transaction is perfectly balanced
        const { rows: allTxs } = await pool.query(
            `SELECT id FROM ledger_transactions WHERE user_id = $1`,
            [mainUser.userId]
        );
        assert.ok(allTxs.length >= 4);
        for (const tx of allTxs) {
            const check = await verifyTransactionBalanced(pool, tx.id);
            assert.equal(check.balanced, true, `Ledger tx ${tx.id} must be balanced`);
        }
    });

    it('supports idempotent wallet-to-salary movement (FR-11) and manual Run Now preview + execution', async () => {
        // Reject moving more than Emergency Wallet's 6,000,000 kobo balance
        const overMove = await apiRequest(`/api/wallets/${emergencyWalletId}/move-to-salary`, {
            method: 'POST',
            token: mainUser.token,
            body: { amountKobo: 9_000_000 },
        });
        assert.equal(overMove.status, 400);
        assert.equal(overMove.body.code, 'INSUFFICIENT_FUNDS');

        // Move 2,000,000 kobo back to salary account with Idempotency-Key
        const moveKey = `move_key_${testId}`;
        const moveRes = await apiRequest(`/api/wallets/${emergencyWalletId}/move-to-salary`, {
            method: 'POST',
            token: mainUser.token,
            headers: { 'Idempotency-Key': moveKey },
            body: { amountKobo: 2_000_000 },
        });
        assert.equal(moveRes.status, 201);
        assert.equal(moveRes.body.data.walletBalanceKobo, 4_000_000);
        assert.equal(moveRes.body.data.salaryAccountBalanceKobo, 11_000_000);

        // Repeating same Idempotency-Key must NOT move funds twice
        const dupMove = await apiRequest(`/api/wallets/${emergencyWalletId}/move-to-salary`, {
            method: 'POST',
            token: mainUser.token,
            headers: { 'Idempotency-Key': moveKey },
            body: { amountKobo: 2_000_000 },
        });
        assert.equal(dupMove.status, 200);
        assert.equal(dupMove.body.data.created, false);
        assert.equal(dupMove.body.data.salaryAccountBalanceKobo, 11_000_000);

        // Preview Run Now against remaining 11,000,000 kobo
        const previewRes = await apiRequest('/api/splits/preview', { token: mainUser.token });
        assert.equal(previewRes.status, 200);
        assert.equal(previewRes.body.data.canRunNow, true);
        assert.equal(previewRes.body.data.availableSalaryBalanceKobo, 11_000_000);
        // 10% (1,100,000) -> will_execute; 30M -> skip; 40M -> skip; 25% (2,750,000) -> will_execute
        assert.equal(previewRes.body.data.projectedWalletsKobo, 1_100_000);
        assert.equal(previewRes.body.data.projectedBeneficiariesKobo, 2_750_000);
        assert.equal(previewRes.body.data.projectedRemainingKobo, 7_150_000);

        // Execute manual Run Now with idempotency key
        const runKey = `manual_run_${testId}`;
        transferBehavior = 'success';
        const runRes = await apiRequest('/api/splits/run', {
            method: 'POST',
            token: mainUser.token,
            headers: { 'Idempotency-Key': runKey },
        });
        assert.equal(runRes.status, 201);
        assert.equal(runRes.body.data.execution.triggerType, 'manual');
        assert.equal(runRes.body.data.execution.allocatedWalletsKobo, 1_100_000);
        assert.equal(runRes.body.data.execution.allocatedBeneficiariesKobo, 2_750_000);
        assert.equal(runRes.body.data.execution.remainingKobo, 7_150_000);

        // Replaying exact same manual Run Now idempotency key returns 200 without re-splitting
        const replayRun = await apiRequest('/api/splits/run', {
            method: 'POST',
            token: mainUser.token,
            headers: { 'Idempotency-Key': runKey },
        });
        assert.equal(replayRun.status, 200);
        assert.equal(replayRun.body.data.execution.id, runRes.body.data.execution.id);
    });

    it('protects uncertain transfers via mandatory reconciliation before retry and handles transfer.reversed webhook with an offsetting reversal ledger transaction', async () => {
        // Trigger a manual split where the beneficiary transfer times out -> uncertain
        transferBehavior = 'timeout';
        const runRes = await apiRequest('/api/splits/run', {
            method: 'POST',
            token: mainUser.token,
            headers: { 'Idempotency-Key': `timeout_run_${testId}` },
        });
        assert.equal(runRes.status, 201);
        const exec = runRes.body.data.execution;
        assert.equal(exec.status, 'pending');

        const benItem = exec.items.find((i) => i.destinationType === 'beneficiary');
        assert.equal(benItem.status, 'pending');
        assert.equal(benItem.transfer.status, 'uncertain');
        const uncertainTransferId = benItem.transfer.id;

        // Salary account MUST hold the uncertain transfer amount in pendingOutflowKobo
        const saPending = await apiRequest('/api/salary-account', { token: mainUser.token });
        assert.equal(saPending.body.data.salaryAccount.pendingOutflowKobo, benItem.requestedAmountKobo);

        // Retrying BEFORE reconciling must be rejected (prevents double-paying beneficiary!)
        const blockedRetry = await apiRequest(`/api/splits/transfers/${uncertainTransferId}/retry`, {
            method: 'POST',
            token: mainUser.token,
        });
        assert.equal(blockedRetry.status, 409);
        assert.equal(blockedRetry.body.code, 'TRANSFER_RECONCILIATION_REQUIRED');

        // Reconcile with Paystack -> provider reports 'failed' -> reserved funds released!
        verifyBehavior = 'failed';
        const reconcileRes = await apiRequest(
            `/api/splits/transfers/${uncertainTransferId}/reconcile`,
            { method: 'POST', token: mainUser.token }
        );
        assert.equal(reconcileRes.status, 200);
        assert.equal(reconcileRes.body.data.transfer.status, 'failed');

        const saReleased = await apiRequest('/api/salary-account', { token: mainUser.token });
        assert.equal(saReleased.body.data.salaryAccount.pendingOutflowKobo, 0);
        const balanceBeforeRetry = saReleased.body.data.salaryAccount.availableBalanceKobo;

        // Now retry succeeds!
        transferBehavior = 'success';
        const retryRes = await apiRequest(`/api/splits/transfers/${uncertainTransferId}/retry`, {
            method: 'POST',
            token: mainUser.token,
        });
        assert.equal(retryRes.status, 200);
        assert.equal(retryRes.body.data.transfer.status, 'successful');
        assert.equal(retryRes.body.data.transfer.retryCount, 1);
        const retriedRef = retryRes.body.data.transfer.providerReference;

        const saAfterRetry = await apiRequest('/api/salary-account', { token: mainUser.token });
        assert.equal(
            saAfterRetry.body.data.salaryAccount.availableBalanceKobo,
            balanceBeforeRetry - benItem.requestedAmountKobo
        );

        // Simulate Paystack sending a delayed `transfer.reversed` webhook
        const revHook = await sendSignedPaystackWebhook({
            event: 'transfer.reversed',
            data: {
                reference: retriedRef,
                reason: 'Beneficiary bank account dormant',
            },
        });
        assert.equal(revHook.status, 200);
        assert.equal(revHook.body.data.handled, true);
        assert.equal(revHook.body.data.changed, true);

        // Funds are restored to salary account via an offsetting `reversal` ledger transaction!
        const saAfterRev = await apiRequest('/api/salary-account', { token: mainUser.token });
        assert.equal(saAfterRev.body.data.salaryAccount.availableBalanceKobo, balanceBeforeRetry);

        const { rows: revTxs } = await pool.query(
            `SELECT id, tx_type, related_transaction_id FROM ledger_transactions WHERE user_id = $1 AND tx_type = 'reversal'`,
            [mainUser.userId]
        );
        assert.equal(revTxs.length, 1);
        assert.ok(revTxs[0].related_transaction_id);
        const revBalanced = await verifyTransactionBalanced(pool, revTxs[0].id);
        assert.equal(revBalanced.balanced, true);
    });
});
