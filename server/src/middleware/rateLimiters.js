import rateLimit from 'express-rate-limit';

function createLimiter({ windowMs, max, message }) {
    return rateLimit({
        windowMs,
        max,
        standardHeaders: true,
        legacyHeaders: false,
        skip: () => process.env.NODE_ENV === 'test',
        message: {
            status: 'error',
            code: 'RATE_LIMIT_EXCEEDED',
            message,
        },
    });
}

export const authRateLimiter = createLimiter({
    windowMs: 15 * 60 * 1000,
    max: 30,
    message: 'Too many authentication attempts. Please try again later.',
});

export const otpResendRateLimiter = createLimiter({
    windowMs: 15 * 60 * 1000,
    max: 5,
    message: 'Too many verification code requests. Please wait before trying again.',
});

export const kycRateLimiter = createLimiter({
    windowMs: 15 * 60 * 1000,
    max: 15,
    message: 'Too many identity verification attempts. Please wait a few minutes and try again.',
});
