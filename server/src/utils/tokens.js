import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { AppError } from './AppError.js';

function getJwtSecret() {
    const secret = process.env.JWT_SECRET;
    if (!secret || secret.length < 16) {
        throw new Error('JWT_SECRET must be set and at least 16 characters long.');
    }
    return secret;
}

export function generateNumericCode(digits = 6) {
    const min = 10 ** (digits - 1);
    const max = 10 ** digits;
    return String(crypto.randomInt(min, max));
}

export function hashToken(rawToken) {
    return crypto.createHash('sha256').update(String(rawToken)).digest('hex');
}

export function verifyTokenHash(rawToken, storedHash) {
    const computed = Buffer.from(hashToken(rawToken), 'hex');
    const expected = Buffer.from(storedHash, 'hex');

    if (computed.length !== expected.length) {
        return false;
    }

    return crypto.timingSafeEqual(computed, expected);
}

export function signAccessToken(user) {
    const secret = getJwtSecret();
    const expiresIn = process.env.JWT_EXPIRES_IN || '1d';

    return jwt.sign(
        {
            sub: user.id,
            role: user.role,
        },
        secret,
        {
            expiresIn,
            issuer: 'paysplit-api',
        }
    );
}

export function verifyAccessToken(token) {
    const secret = getJwtSecret();

    try {
        return jwt.verify(token, secret, { issuer: 'paysplit-api' });
    } catch (error) {
        if (error.name === 'TokenExpiredError') {
            throw new AppError(401, 'TOKEN_EXPIRED', 'Your session has expired. Please sign in again.');
        }
        throw new AppError(401, 'INVALID_TOKEN', 'Invalid authentication token.');
    }
}
