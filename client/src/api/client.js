function resolveApiBase() {
    const raw = (import.meta.env.VITE_API_URL || '/api').trim().replace(/\/+$/, '');
    if (raw === '/api' || raw.endsWith('/api')) {
        return raw;
    }
    return `${raw}/api`;
}

const API_BASE = resolveApiBase();
const TOKEN_KEY = 'paysplit_token';

export function getStoredToken() {
    return localStorage.getItem(TOKEN_KEY);
}

export function setStoredToken(token) {
    if (token) {
        localStorage.setItem(TOKEN_KEY, token);
    } else {
        localStorage.removeItem(TOKEN_KEY);
    }
}

export class ApiError extends Error {
    constructor(status, code, message, details = null) {
        super(message);
        this.name = 'ApiError';
        this.status = status;
        this.code = code;
        this.details = details;
    }
}

export async function apiFetch(path, { method = 'GET', body, headers = {}, token } = {}) {
    const authToken = token !== undefined ? token : getStoredToken();
    const finalHeaders = { ...headers };

    if (body !== undefined && !finalHeaders['Content-Type']) {
        finalHeaders['Content-Type'] = 'application/json';
    }
    if (authToken) {
        finalHeaders.Authorization = `Bearer ${authToken}`;
    }

    const res = await fetch(`${API_BASE}${path}`, {
        method,
        headers: finalHeaders,
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    let payload = null;
    try {
        payload = await res.json();
    } catch {
        payload = null;
    }

    if (!res.ok) {
        const message =
            payload?.message ||
            (res.status === 401
                ? 'Your session has expired. Please sign in again.'
                : `Request failed with HTTP ${res.status}.`);
        throw new ApiError(res.status, payload?.code || 'REQUEST_FAILED', message, payload?.details);
    }

    return payload;
}

export async function downloadFile(path, fallbackFilename) {
    const authToken = getStoredToken();
    const res = await fetch(`${API_BASE}${path}`, {
        method: 'GET',
        headers: authToken ? { Authorization: `Bearer ${authToken}` } : {},
    });

    if (!res.ok) {
        let message = `Download failed (${res.status}).`;
        try {
            const errJson = await res.json();
            message = errJson.message || message;
        } catch {
            // ignore
        }
        throw new ApiError(res.status, 'DOWNLOAD_FAILED', message);
    }

    const blob = await res.blob();
    const disposition = res.headers.get('content-disposition') || '';
    const match = disposition.match(/filename="?([^"]+)"?/i);
    const filename = match?.[1] || fallbackFilename;

    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}
