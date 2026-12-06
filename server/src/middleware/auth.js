import pool from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import { verifyAccessToken } from '../utils/tokens.js';
import { computeNextExpectedSalaryDate } from '../utils/dates.js';

export function serializeUser(row) {
    return {
        id: row.id,
        firstName: row.first_name,
        lastName: row.last_name,
        email: row.email,
        country: row.country,
        phoneNumber: row.phone_number,
        role: row.role,
        emailVerified: row.email_verified,
        kycStatus: row.kyc_status,
        expectedSalaryDay: row.expected_salary_day,
        nextExpectedSalaryDate: computeNextExpectedSalaryDate(row.expected_salary_day),
        profileCompleted: Boolean(row.country && row.phone_number),
        canPerformFinancialActions: Boolean(row.email_verified && row.kyc_status === 'approved'),
        createdAt: row.created_at,
    };
}

export async function requireAuth(req, res, next) {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
        throw new AppError(401, 'AUTH_REQUIRED', 'Authentication token is required.');
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
        throw new AppError(401, 'AUTH_REQUIRED', 'Authentication token is required.');
    }

    const payload = verifyAccessToken(token);

    const { rows } = await pool.query(
        `
        SELECT
            id,
            first_name,
            last_name,
            email,
            country,
            phone_number,
            role,
            email_verified,
            kyc_status,
            expected_salary_day,
            is_active,
            created_at
        FROM users
        WHERE id = $1
        `,
        [payload.sub]
    );

    const userRow = rows[0];
    if (!userRow || !userRow.is_active) {
        throw new AppError(401, 'ACCOUNT_UNAVAILABLE', 'This account is unavailable or no longer active.');
    }

    req.user = serializeUser(userRow);
    next();
}

export function requireEmailVerified(req, res, next) {
    if (!req.user?.emailVerified) {
        throw new AppError(
            403,
            'EMAIL_NOT_VERIFIED',
            'Please verify your email address before accessing this resource.'
        );
    }
    next();
}

export function requireKycApproved(req, res, next) {
    if (req.user?.kycStatus !== 'approved') {
        throw new AppError(
            403,
            'KYC_REQUIRED',
            'Complete identity verification (KYC) to unlock financial actions.',
            {
                kycStatus: req.user?.kycStatus || 'not_started',
                nextStep: 'Complete profile setup and identity verification.',
            }
        );
    }
    next();
}

export function requireAdmin(req, res, next) {
    if (req.user?.role !== 'admin') {
        throw new AppError(403, 'ADMIN_REQUIRED', 'Administrator privileges are required.');
    }
    next();
}
