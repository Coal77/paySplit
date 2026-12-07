import { ZodError } from 'zod';
import { AppError } from '../utils/AppError.js';

export function notFoundHandler(req, res) {
    res.status(404).json({
        status: 'error',
        code: 'NOT_FOUND',
        message: `Route ${req.method} ${req.originalUrl} not found.`,
    });
}

export function errorHandler(err, req, res, _next) {
    if (err instanceof AppError) {
        return res.status(err.statusCode).json({
            status: 'error',
            code: err.code,
            message: err.message,
            ...(err.details ? { details: err.details } : {}),
        });
    }

    if (err instanceof ZodError) {
        const fieldErrors = err.issues.map((issue) => ({
            field: issue.path.join('.'),
            message: issue.message,
        }));

        return res.status(400).json({
            status: 'error',
            code: 'VALIDATION_ERROR',
            message: fieldErrors[0]?.message || 'Invalid request data.',
            details: fieldErrors,
        });
    }

    // PostgreSQL unique constraint violation
    if (err?.code === '23505') {
        return res.status(409).json({
            status: 'error',
            code: 'CONFLICT',
            message: 'A record with these details already exists.',
        });
    }

    // PostgreSQL invalid UUID / input syntax
    if (err?.code === '22P02') {
        return res.status(400).json({
            status: 'error',
            code: 'INVALID_IDENTIFIER',
            message: 'Invalid identifier format.',
        });
    }

    // Express JSON parse error
    if (err?.type === 'entity.parse.failed') {
        return res.status(400).json({
            status: 'error',
            code: 'INVALID_JSON',
            message: 'Request body contains invalid JSON.',
        });
    }

    // Express body size limit exceeded
    if (err?.type === 'entity.too.large') {
        return res.status(413).json({
            status: 'error',
            code: 'PAYLOAD_TOO_LARGE',
            message: 'Request payload is too large.',
        });
    }

    if (process.env.NODE_ENV !== 'test') {
        console.error('Unhandled error:', err);
    }

    return res.status(500).json({
        status: 'error',
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected error occurred.',
    });
}
