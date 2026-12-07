import crypto from 'node:crypto';
import { AppError } from '../utils/AppError.js';

const DEFAULT_BASE_URL = 'https://api.paystack.co';
const REQUEST_TIMEOUT_MS = 15_000;
const BANK_CACHE_TTL_MS = 15 * 60 * 1000;

let customTestClient = null;
const bankListCache = new Map();

export function setPaystackClientForTest(clientFn) {
    customTestClient = clientFn;
}

export function clearPaystackCachesForTest() {
    bankListCache.clear();
}

export function isPaystackConfigured() {
    return Boolean(customTestClient || process.env.PAYSTACK_SECRET_KEY?.trim());
}

function getBaseUrl() {
    return (process.env.PAYSTACK_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');
}

function getSecretKey() {
    const key = process.env.PAYSTACK_SECRET_KEY?.trim();
    if (!key) {
        throw new AppError(
            503,
            'PAYMENT_PROVIDER_NOT_CONFIGURED',
            'Paystack API key is not configured on the server.'
        );
    }
    return key;
}

async function paystackRequest(method, path, { query = null, body = null } = {}) {
    if (customTestClient) {
        return customTestClient({ method, path, query, body });
    }

    const secretKey = getSecretKey();
    const url = new URL(`${getBaseUrl()}${path}`);
    if (query) {
        for (const [k, v] of Object.entries(query)) {
            if (v !== undefined && v !== null && v !== '') {
                url.searchParams.set(k, String(v));
            }
        }
    }

    let response;
    try {
        response = await fetch(url, {
            method,
            headers: {
                Authorization: `Bearer ${secretKey}`,
                'Content-Type': 'application/json',
                Accept: 'application/json',
            },
            body: body ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
    } catch (err) {
        throw new AppError(
            502,
            'PAYMENT_PROVIDER_UNAVAILABLE',
            'Unable to reach the payment provider. Please try again shortly.',
            { reason: err.name === 'TimeoutError' ? 'timeout' : err.message }
        );
    }

    let payload = null;
    try {
        payload = await response.json();
    } catch {
        payload = null;
    }

    if (!response.ok || payload?.status === false) {
        const providerMessage =
            payload?.message || `Payment provider responded with HTTP ${response.status}.`;

        if (response.status === 401) {
            throw new AppError(
                502,
                'PAYMENT_PROVIDER_AUTH_ERROR',
                'Payment provider authentication failed. Check server configuration.',
                { providerMessage }
            );
        }

        if (response.status === 403) {
            throw new AppError(
                502,
                'PAYMENT_PROVIDER_FEATURE_UNAVAILABLE',
                providerMessage,
                { providerStatus: response.status, providerMessage }
            );
        }

        if (response.status === 429) {
            throw new AppError(
                503,
                'PAYMENT_PROVIDER_RATE_LIMITED',
                'Payment provider rate limit reached. Please try again in a moment.',
                { providerMessage }
            );
        }

        if (response.status === 400 || response.status === 422 || response.status === 404) {
            throw new AppError(
                400,
                'PAYMENT_PROVIDER_VALIDATION_ERROR',
                providerMessage,
                { providerStatus: response.status, providerMessage }
            );
        }

        throw new AppError(
            502,
            'PAYMENT_PROVIDER_ERROR',
            providerMessage,
            { providerStatus: response.status, providerMessage }
        );
    }

    return payload;
}

export async function listBanks({ country = 'nigeria', forceRefresh = false } = {}) {
    const cacheKey = country.toLowerCase();
    const cached = bankListCache.get(cacheKey);
    if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
        return cached.banks;
    }

    const payload = await paystackRequest('GET', '/bank', {
        query: { country: cacheKey, perPage: 100 },
    });

    const banks = (Array.isArray(payload.data) ? payload.data : [])
        .filter((bank) => bank.active !== false && bank.code && bank.name)
        .map((bank) => ({
            code: String(bank.code),
            name: String(bank.name),
            slug: bank.slug ? String(bank.slug) : null,
            type: bank.type ? String(bank.type) : 'nuban',
            currency: bank.currency ? String(bank.currency) : 'NGN',
        }))
        .sort((a, b) => a.name.localeCompare(b.name));

    bankListCache.set(cacheKey, {
        banks,
        expiresAt: Date.now() + BANK_CACHE_TTL_MS,
    });

    return banks;
}

export async function resolveBankAccount({ accountNumber, bankCode }) {
    const payload = await paystackRequest('GET', '/bank/resolve', {
        query: {
            account_number: accountNumber,
            bank_code: bankCode,
        },
    });

    const data = payload.data || {};
    if (!data.account_name) {
        throw new AppError(
            400,
            'ACCOUNT_RESOLUTION_FAILED',
            'Could not verify bank account details. Check the account number and bank.'
        );
    }

    return {
        accountNumber: String(data.account_number || accountNumber),
        accountName: String(data.account_name).trim(),
        bankId: data.bank_id ?? null,
    };
}

export async function createOrGetCustomer({ email, firstName, lastName, phone }) {
    const payload = await paystackRequest('POST', '/customer', {
        body: {
            email,
            first_name: firstName,
            last_name: lastName,
            ...(phone ? { phone } : {}),
        },
    });

    const data = payload.data || {};
    if (!data.customer_code) {
        throw new AppError(
            502,
            'PAYMENT_PROVIDER_ERROR',
            'Payment provider did not return a customer code.'
        );
    }

    return {
        customerCode: String(data.customer_code),
        email: data.email || email,
        raw: data,
    };
}

export async function assignDedicatedVirtualAccount({
    customerCode,
    preferredBank = process.env.PAYSTACK_DVA_BANK || 'test-bank',
}) {
    const payload = await paystackRequest('POST', '/dedicated_account', {
        body: {
            customer: customerCode,
            preferred_bank: preferredBank,
        },
    });

    const data = payload.data || {};
    const bank = data.bank || {};

    if (!data.account_number || !data.account_name) {
        throw new AppError(
            502,
            'PAYMENT_PROVIDER_ERROR',
            'Payment provider did not return virtual account details.'
        );
    }

    return {
        providerAccountReference: String(data.id ?? data.account_number),
        accountNumber: String(data.account_number),
        accountName: String(data.account_name),
        bankName: String(bank.name || 'Paystack Test Bank'),
        bankCode: bank.id ? String(bank.id) : bank.slug ? String(bank.slug) : null,
        currency: String(data.currency || 'NGN'),
        active: Boolean(data.active ?? true),
        raw: data,
    };
}

export async function createTransferRecipient({
    name,
    accountNumber,
    bankCode,
    currency = 'NGN',
    description = undefined,
}) {
    const payload = await paystackRequest('POST', '/transferrecipient', {
        body: {
            type: 'nuban',
            name,
            account_number: accountNumber,
            bank_code: bankCode,
            currency,
            ...(description ? { description } : {}),
        },
    });

    const data = payload.data || {};
    const details = data.details || {};

    if (!data.recipient_code) {
        throw new AppError(
            502,
            'PAYMENT_PROVIDER_ERROR',
            'Payment provider did not return a transfer recipient code.'
        );
    }

    return {
        recipientCode: String(data.recipient_code),
        name: String(data.name || name),
        accountNumber: String(details.account_number || accountNumber),
        bankCode: String(details.bank_code || bankCode),
        bankName: details.bank_name ? String(details.bank_name) : null,
        currency: String(data.currency || currency),
        active: Boolean(data.active ?? true),
    };
}

export function normalizePaystackTransferStatus(rawStatus) {
    const status = String(rawStatus || '').trim().toLowerCase();
    if (status === 'success' || status === 'successful') {
        return 'successful';
    }
    if (status === 'failed' || status === 'abandoned') {
        return 'failed';
    }
    if (status === 'reversed') {
        return 'reversed';
    }
    if (status === 'pending' || status === 'otp' || status === 'queued' || status === 'received') {
        return 'processing';
    }
    return 'uncertain';
}

export async function initiateTransfer({
    amountKobo,
    recipientCode,
    reference,
    reason = 'PaySplit salary disbursement',
    currency = 'NGN',
}) {
    const payload = await paystackRequest('POST', '/transfer', {
        body: {
            source: 'balance',
            amount: amountKobo,
            recipient: recipientCode,
            reference,
            reason,
            currency,
        },
    });

    const data = payload.data || {};
    return {
        provider: 'paystack',
        transferCode: data.transfer_code ? String(data.transfer_code) : null,
        reference: String(data.reference || reference),
        status: normalizePaystackTransferStatus(data.status),
        rawStatus: data.status ? String(data.status) : null,
        amountKobo: Number(data.amount ?? amountKobo),
        currency: String(data.currency || currency),
        raw: data,
    };
}

export async function verifyTransfer(reference) {
    const payload = await paystackRequest('GET', `/transfer/verify/${encodeURIComponent(reference)}`);
    const data = payload.data || {};

    return {
        provider: 'paystack',
        transferCode: data.transfer_code ? String(data.transfer_code) : null,
        reference: String(data.reference || reference),
        status: normalizePaystackTransferStatus(data.status),
        rawStatus: data.status ? String(data.status) : null,
        amountKobo: data.amount !== undefined ? Number(data.amount) : null,
        failureReason: data.failures || data.gateway_response || null,
        raw: data,
    };
}

export function verifyPaystackWebhookSignature(rawBody, signatureHeader) {
    const secretKey = process.env.PAYSTACK_SECRET_KEY?.trim();
    if (!secretKey || !signatureHeader || !rawBody) {
        return false;
    }

    const expected = crypto
        .createHmac('sha512', secretKey)
        .update(rawBody)
        .digest('hex');

    const expectedBuf = Buffer.from(expected, 'utf8');
    const providedBuf = Buffer.from(String(signatureHeader), 'utf8');

    if (expectedBuf.length !== providedBuf.length) {
        return false;
    }

    return crypto.timingSafeEqual(expectedBuf, providedBuf);
}
