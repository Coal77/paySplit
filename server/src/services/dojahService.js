import { AppError } from '../utils/AppError.js';

const DEFAULT_BASE_URL = 'https://sandbox.dojah.io';
const REQUEST_TIMEOUT_MS = 20_000;

let customTestClient = null;

export function setDojahClientForTest(clientFn) {
    customTestClient = clientFn;
}

export function isDojahConfigured() {
    return Boolean(
        customTestClient ||
            (process.env.DOJAH_APP_ID?.trim() && process.env.DOJAH_SECRET_KEY?.trim())
    );
}

function getBaseUrl() {
    return (process.env.DOJAH_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');
}

function getCredentials() {
    const appId = process.env.DOJAH_APP_ID?.trim();
    const secretKey = process.env.DOJAH_SECRET_KEY?.trim();

    if (!appId || !secretKey) {
        throw new AppError(
            503,
            'KYC_PROVIDER_NOT_CONFIGURED',
            'Dojah KYC credentials are not configured on the server.'
        );
    }

    return { appId, secretKey };
}

export function stripBase64DataUri(imageString) {
    const raw = String(imageString || '').trim();
    const commaIdx = raw.indexOf(',');
    if (raw.startsWith('data:') && commaIdx !== -1) {
        return raw.slice(commaIdx + 1).trim();
    }
    return raw;
}

async function dojahRequest(method, path, { query = null, body = null } = {}) {
    if (customTestClient) {
        return customTestClient({ method, path, query, body });
    }

    const { appId, secretKey } = getCredentials();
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
                AppId: appId,
                // Dojah expects the raw Secret Key in Authorization (no "Bearer " prefix)
                Authorization: secretKey,
                'Content-Type': 'application/json',
                Accept: 'application/json',
            },
            body: body ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
    } catch (err) {
        throw new AppError(
            502,
            'KYC_PROVIDER_UNAVAILABLE',
            'Unable to reach the identity verification provider. Please try again shortly.',
            { reason: err.name === 'TimeoutError' ? 'timeout' : err.message }
        );
    }

    let payload = null;
    try {
        payload = await response.json();
    } catch {
        payload = null;
    }

    if (!response.ok || payload?.error) {
        const providerMessage =
            (typeof payload?.error === 'string' ? payload.error : payload?.error?.message) ||
            payload?.message ||
            `KYC provider responded with HTTP ${response.status}.`;

        if (response.status === 401 || response.status === 403) {
            throw new AppError(
                502,
                'KYC_PROVIDER_AUTH_ERROR',
                'KYC provider authentication or permission failed. Check Dojah sandbox credentials.',
                { providerStatus: response.status, providerMessage }
            );
        }

        if (response.status === 429) {
            throw new AppError(
                503,
                'KYC_PROVIDER_RATE_LIMITED',
                'Identity verification rate limit reached. Please try again in a moment.',
                { providerMessage }
            );
        }

        if (response.status === 400 || response.status === 404 || response.status === 422) {
            throw new AppError(
                400,
                'KYC_VERIFICATION_FAILED',
                providerMessage,
                { providerStatus: response.status, providerMessage }
            );
        }

        throw new AppError(
            502,
            'KYC_PROVIDER_ERROR',
            providerMessage,
            { providerStatus: response.status, providerMessage }
        );
    }

    return payload;
}

const SENSITIVE_BLOB_KEYS = new Set(['image', 'photo', 'selfie', 'face_image', 'signature']);

export function sanitizeProviderEntity(entity) {
    if (!entity || typeof entity !== 'object') {
        return {};
    }

    const cleaned = {};
    for (const [key, value] of Object.entries(entity)) {
        if (SENSITIVE_BLOB_KEYS.has(key.toLowerCase())) {
            cleaned[key] = '[redacted]';
            continue;
        }
        cleaned[key] = value;
    }
    return cleaned;
}

function extractStringField(value) {
    return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export async function lookupNigeriaBvn(bvn) {
    const payload = await dojahRequest('GET', '/api/v1/kyc/bvn/full', {
        query: { bvn },
    });

    const entity = payload?.entity || {};
    if (!entity || Object.keys(entity).length === 0) {
        throw new AppError(
            400,
            'KYC_VERIFICATION_FAILED',
            'Could not verify this BVN. Please double-check the 11-digit number and try again.'
        );
    }

    return {
        verified: true,
        providerReference: extractStringField(entity.customer) || null,
        firstName: extractStringField(entity.first_name),
        lastName: extractStringField(entity.last_name),
        middleName: extractStringField(entity.middle_name),
        dateOfBirth: extractStringField(entity.date_of_birth),
        phoneNumber:
            extractStringField(entity.phone_number1) || extractStringField(entity.phone_number),
        gender: extractStringField(entity.gender),
        rawEntity: sanitizeProviderEntity(entity),
    };
}

export async function lookupNigeriaNin(nin) {
    const payload = await dojahRequest('GET', '/api/v1/kyc/nin', {
        query: { nin },
    });

    const entity = payload?.entity || {};
    if (!entity || Object.keys(entity).length === 0) {
        throw new AppError(
            400,
            'KYC_VERIFICATION_FAILED',
            'Could not verify this NIN. Please double-check the 11-digit number and try again.'
        );
    }

    return {
        verified: true,
        providerReference: extractStringField(entity.customer) || null,
        firstName: extractStringField(entity.first_name) || extractStringField(entity.firstname),
        lastName: extractStringField(entity.last_name) || extractStringField(entity.surname),
        middleName:
            extractStringField(entity.middle_name) || extractStringField(entity.middlename),
        dateOfBirth:
            extractStringField(entity.date_of_birth) || extractStringField(entity.birthdate),
        phoneNumber:
            extractStringField(entity.phone_number) || extractStringField(entity.telephoneno),
        gender: extractStringField(entity.gender),
        rawEntity: sanitizeProviderEntity(entity),
    };
}

export async function checkFaceLiveness(base64Image) {
    const cleanImage = stripBase64DataUri(base64Image);
    const payload = await dojahRequest('POST', '/api/v1/ml/liveness', {
        body: { image: cleanImage },
    });

    const entity = payload?.entity || {};
    const liveness = entity.liveness || entity;
    const probability = Number(
        liveness.liveness_probability ??
            liveness.confidence ??
            entity.liveness_probability ??
            0
    );
    const rawFlag =
        liveness.liveness_check ??
        liveness.is_live ??
        entity.liveness_check ??
        entity.is_live;

    const passed =
        typeof rawFlag === 'boolean'
            ? rawFlag
            : probability >= 50;

    return {
        passed,
        livenessProbability: Number.isFinite(probability) ? probability : null,
        rawEntity: entity,
    };
}
