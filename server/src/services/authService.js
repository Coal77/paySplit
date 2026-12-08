import bcrypt from 'bcryptjs';
import pool from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import {
    generateNumericCode,
    hashToken,
    verifyTokenHash,
    signAccessToken,
} from '../utils/tokens.js';
import { validateAndNormalizePhone } from '../utils/phone.js';
import { serializeUser } from '../middleware/auth.js';
import {
    sendVerificationCodeEmail,
    sendPasswordResetEmail,
} from './emailService.js';
import { recordAuditLog } from './auditService.js';

const BCRYPT_ROUNDS = 12;
const OTP_EXPIRY_MINUTES = 15;
const MAX_OTP_ATTEMPTS = 5;
const RESEND_COOLDOWN_SECONDS = Number(process.env.OTP_RESEND_COOLDOWN_SECONDS || 60);

// Precomputed dummy bcrypt hash so failed logins for non-existent emails perform
// comparable work and resist timing-based account enumeration.
const DUMMY_PASSWORD_HASH =
    '$2b$12$C6UzMDM.H6dfI/f/IKxGhu6pZ8V0y.8tU9h1w2V6f1W5Z5y5q5q5q';

function allowSandboxCodePreview() {
    const env = (process.env.NODE_ENV || 'development').trim().toLowerCase();
    return (
        env === 'development' ||
        process.env.EMAIL_SANDBOX_FALLBACK_PREVIEW === 'true'
    );
}

async function issueVerificationToken(client, { userId, tokenType }) {
    // Invalidate any previously issued unused codes of the same type.
    await client.query(
        `
        UPDATE verification_tokens
        SET used_at = NOW()
        WHERE user_id = $1
            AND token_type = $2
            AND used_at IS NULL
        `,
        [userId, tokenType]
    );

    const code = generateNumericCode(6);
    const tokenHash = hashToken(code);

    await client.query(
        `
        INSERT INTO verification_tokens (user_id, token_type, token_hash, expires_at)
        VALUES ($1, $2, $3, NOW() + ($4 || ' minutes')::interval)
        `,
        [userId, tokenType, tokenHash, String(OTP_EXPIRY_MINUTES)]
    );

    return code;
}

async function consumeVerificationToken({ userId, tokenType, code }) {
    const { rows } = await pool.query(
        `
        SELECT id, token_hash, expires_at, attempts
        FROM verification_tokens
        WHERE user_id = $1
            AND token_type = $2
            AND used_at IS NULL
        ORDER BY created_at DESC
        LIMIT 1
        `,
        [userId, tokenType]
    );

    const tokenRow = rows[0];
    if (!tokenRow) {
        throw new AppError(
            400,
            'INVALID_OR_EXPIRED_CODE',
            'Verification code is invalid or expired. Please request a new code.'
        );
    }

    if (new Date(tokenRow.expires_at).getTime() <= Date.now()) {
        await pool.query(
            'UPDATE verification_tokens SET used_at = NOW() WHERE id = $1',
            [tokenRow.id]
        );
        throw new AppError(
            400,
            'CODE_EXPIRED',
            'This verification code has expired. Please request a new code.'
        );
    }

    const isMatch = verifyTokenHash(code, tokenRow.token_hash);

    if (!isMatch) {
        // Persist failed attempt count immediately so rollback cannot undo brute-force protection.
        const { rows: updatedRows } = await pool.query(
            `
            UPDATE verification_tokens
            SET
                attempts = attempts + 1,
                used_at = CASE WHEN attempts + 1 >= $2 THEN NOW() ELSE NULL END
            WHERE id = $1
            RETURNING attempts
            `,
            [tokenRow.id, MAX_OTP_ATTEMPTS]
        );

        const attempts = updatedRows[0]?.attempts || MAX_OTP_ATTEMPTS;
        if (attempts >= MAX_OTP_ATTEMPTS) {
            throw new AppError(
                400,
                'TOO_MANY_ATTEMPTS',
                'Too many invalid attempts. Please request a new verification code.'
            );
        }

        throw new AppError(400, 'INVALID_CODE', 'Invalid verification code.');
    }

    return tokenRow.id;
}

export async function registerUser({ firstName, lastName, email, password, ipAddress }) {
    const existing = await pool.query('SELECT id FROM users WHERE email = $1', [email]);
    if (existing.rows.length > 0) {
        throw new AppError(409, 'EMAIL_ALREADY_REGISTERED', 'An account with this email already exists.');
    }

    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const client = await pool.connect();

    let createdUser;
    let verificationCode;

    try {
        await client.query('BEGIN');

        const { rows } = await client.query(
            `
            INSERT INTO users (first_name, last_name, email, password_hash)
            VALUES ($1, $2, $3, $4)
            RETURNING
                id, first_name, last_name, email, country, phone_number,
                role, email_verified, kyc_status, expected_salary_day, created_at
            `,
            [firstName, lastName, email, passwordHash]
        );
        createdUser = rows[0];

        await client.query(
            'INSERT INTO notification_preferences (user_id) VALUES ($1)',
            [createdUser.id]
        );

        verificationCode = await issueVerificationToken(client, {
            userId: createdUser.id,
            tokenType: 'email_verification',
        });

        await recordAuditLog(client, {
            actorUserId: createdUser.id,
            actorRole: createdUser.role,
            action: 'user.registered',
            targetType: 'user',
            targetId: createdUser.id,
            ipAddress,
        });

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        if (err?.code === '23505') {
            throw new AppError(409, 'EMAIL_ALREADY_REGISTERED', 'An account with this email already exists.');
        }
        throw err;
    } finally {
        client.release();
    }

    // Dispatch email outside the DB transaction so external network latency never holds DB locks.
    let emailDelivery = { delivered: false, provider: 'console' };
    try {
        emailDelivery = await sendVerificationCodeEmail({
            to: createdUser.email,
            firstName: createdUser.first_name,
            code: verificationCode,
            expiresMinutes: OTP_EXPIRY_MINUTES,
        });
    } catch (emailErr) {
        console.error('Registration verification email failed to send:', emailErr.message);
    }

    const showSandboxCode =
        Boolean(emailDelivery?.sandboxRestricted || emailDelivery?.provider === 'console') &&
        allowSandboxCodePreview();

    return {
        user: serializeUser(createdUser),
        emailDelivery: emailDelivery.provider,
        ...(showSandboxCode ? { sandboxVerificationCode: verificationCode } : {}),
    };
}

export async function verifyEmailCode({ email, code, ipAddress }) {
    const { rows } = await pool.query(
        `
        SELECT
            id, first_name, last_name, email, country, phone_number,
            role, email_verified, kyc_status, expected_salary_day, is_active, created_at
        FROM users
        WHERE email = $1
        `,
        [email]
    );

    const userRow = rows[0];
    if (!userRow || !userRow.is_active) {
        throw new AppError(
            400,
            'INVALID_OR_EXPIRED_CODE',
            'Verification code is invalid or expired. Please request a new code.'
        );
    }

    if (userRow.email_verified) {
        const token = signAccessToken(userRow);
        return { user: serializeUser(userRow), token, alreadyVerified: true };
    }

    const tokenId = await consumeVerificationToken({
        userId: userRow.id,
        tokenType: 'email_verification',
        code,
    });

    const client = await pool.connect();
    let updatedUser;

    try {
        await client.query('BEGIN');

        await client.query(
            'UPDATE verification_tokens SET used_at = NOW() WHERE id = $1',
            [tokenId]
        );

        const { rows: updatedRows } = await client.query(
            `
            UPDATE users
            SET email_verified = TRUE, updated_at = NOW()
            WHERE id = $1
            RETURNING
                id, first_name, last_name, email, country, phone_number,
                role, email_verified, kyc_status, expected_salary_day, created_at
            `,
            [userRow.id]
        );
        updatedUser = updatedRows[0];

        await recordAuditLog(client, {
            actorUserId: updatedUser.id,
            actorRole: updatedUser.role,
            action: 'user.email_verified',
            targetType: 'user',
            targetId: updatedUser.id,
            ipAddress,
        });

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }

    const token = signAccessToken(updatedUser);
    return { user: serializeUser(updatedUser), token, alreadyVerified: false };
}

export async function resendVerificationCode({ email }) {
    const { rows } = await pool.query(
        `
        SELECT id, first_name, email, email_verified, is_active
        FROM users
        WHERE email = $1
        `,
        [email]
    );

    const userRow = rows[0];
    if (!userRow || !userRow.is_active || userRow.email_verified) {
        // Generic response avoids leaking whether an email is registered or already verified.
        return { sent: false };
    }

    const { rows: recentRows } = await pool.query(
        `
        SELECT created_at
        FROM verification_tokens
        WHERE user_id = $1
            AND token_type = 'email_verification'
        ORDER BY created_at DESC
        LIMIT 1
        `,
        [userRow.id]
    );

    if (recentRows.length > 0 && RESEND_COOLDOWN_SECONDS > 0) {
        const elapsedSeconds = (Date.now() - new Date(recentRows[0].created_at).getTime()) / 1000;
        if (elapsedSeconds < RESEND_COOLDOWN_SECONDS) {
            const waitSeconds = Math.ceil(RESEND_COOLDOWN_SECONDS - elapsedSeconds);
            throw new AppError(
                429,
                'RESEND_COOLDOWN',
                `Please wait ${waitSeconds} second(s) before requesting another verification code.`,
                { retryAfterSeconds: waitSeconds }
            );
        }
    }

    const client = await pool.connect();
    let code;

    try {
        await client.query('BEGIN');
        code = await issueVerificationToken(client, {
            userId: userRow.id,
            tokenType: 'email_verification',
        });
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }

    let emailDelivery = { delivered: false, provider: 'console' };
    try {
        emailDelivery = await sendVerificationCodeEmail({
            to: userRow.email,
            firstName: userRow.first_name,
            code,
            expiresMinutes: OTP_EXPIRY_MINUTES,
        });
    } catch (emailErr) {
        console.error('Resend verification email failed to send:', emailErr.message);
        throw new AppError(
            502,
            'EMAIL_DELIVERY_FAILED',
            'Unable to deliver the verification email right now. Please try again shortly.'
        );
    }

    const showSandboxCode =
        Boolean(emailDelivery?.sandboxRestricted || emailDelivery?.provider === 'console') &&
        allowSandboxCodePreview();

    return {
        sent: true,
        emailDelivery: emailDelivery.provider,
        ...(showSandboxCode ? { sandboxVerificationCode: code } : {}),
    };
}

export async function loginUser({ email, password, ipAddress }) {
    const { rows } = await pool.query(
        `
        SELECT
            id, first_name, last_name, email, password_hash, country, phone_number,
            role, email_verified, kyc_status, expected_salary_day, is_active, created_at
        FROM users
        WHERE email = $1
        `,
        [email]
    );

    const userRow = rows[0];
    const hashToCompare = userRow ? userRow.password_hash : DUMMY_PASSWORD_HASH;
    const passwordMatches = await bcrypt.compare(password, hashToCompare);

    if (!userRow || !passwordMatches) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    }

    if (!userRow.is_active) {
        throw new AppError(403, 'ACCOUNT_DISABLED', 'This account has been deactivated.');
    }

    if (!userRow.email_verified) {
        throw new AppError(
            403,
            'EMAIL_NOT_VERIFIED',
            'Please verify your email address before signing in.',
            { email: userRow.email }
        );
    }

    await recordAuditLog(pool, {
        actorUserId: userRow.id,
        actorRole: userRow.role,
        action: userRow.role === 'admin' ? 'admin.login' : 'user.login',
        targetType: 'user',
        targetId: userRow.id,
        ipAddress,
    });

    const token = signAccessToken(userRow);
    return {
        token,
        user: serializeUser(userRow),
    };
}

export async function requestPasswordReset({ email, ipAddress }) {
    const { rows } = await pool.query(
        'SELECT id, first_name, email, role, is_active FROM users WHERE email = $1',
        [email]
    );

    const userRow = rows[0];
    if (!userRow || !userRow.is_active) {
        return { sent: false };
    }

    const client = await pool.connect();
    let code;

    try {
        await client.query('BEGIN');
        code = await issueVerificationToken(client, {
            userId: userRow.id,
            tokenType: 'password_reset',
        });

        await recordAuditLog(client, {
            actorUserId: userRow.id,
            actorRole: userRow.role,
            action: 'user.password_reset_requested',
            targetType: 'user',
            targetId: userRow.id,
            ipAddress,
        });

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }

    let emailDelivery = { delivered: false, provider: 'console' };
    try {
        emailDelivery = await sendPasswordResetEmail({
            to: userRow.email,
            firstName: userRow.first_name,
            code,
            expiresMinutes: OTP_EXPIRY_MINUTES,
        });
    } catch (emailErr) {
        console.error('Password reset email failed to send:', emailErr.message);
        throw new AppError(
            502,
            'EMAIL_DELIVERY_FAILED',
            'Unable to deliver the password reset email right now. Please try again shortly.'
        );
    }

    const showSandboxCode =
        Boolean(emailDelivery?.sandboxRestricted || emailDelivery?.provider === 'console') &&
        allowSandboxCodePreview();

    return {
        sent: true,
        emailDelivery: emailDelivery.provider,
        ...(showSandboxCode ? { sandboxResetCode: code } : {}),
    };
}

export async function resetPassword({ email, code, newPassword, ipAddress }) {
    const { rows } = await pool.query(
        'SELECT id, role, is_active FROM users WHERE email = $1',
        [email]
    );

    const userRow = rows[0];
    if (!userRow || !userRow.is_active) {
        throw new AppError(
            400,
            'INVALID_OR_EXPIRED_CODE',
            'Reset code is invalid or expired. Please request a new code.'
        );
    }

    const tokenId = await consumeVerificationToken({
        userId: userRow.id,
        tokenType: 'password_reset',
        code,
    });

    const newHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        await client.query(
            'UPDATE verification_tokens SET used_at = NOW() WHERE id = $1',
            [tokenId]
        );

        await client.query(
            'UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2',
            [newHash, userRow.id]
        );

        await recordAuditLog(client, {
            actorUserId: userRow.id,
            actorRole: userRow.role,
            action: 'user.password_reset_completed',
            targetType: 'user',
            targetId: userRow.id,
            ipAddress,
        });

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

export async function updateProfile({ userId, firstName, lastName, country, phoneNumber, ipAddress }) {
    const { rows: currentRows } = await pool.query(
        `
        SELECT id, first_name, last_name, country, phone_number, role
        FROM users
        WHERE id = $1
        `,
        [userId]
    );

    const current = currentRows[0];
    if (!current) {
        throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');
    }

    const nextFirstName = firstName ?? current.first_name;
    const nextLastName = lastName ?? current.last_name;
    const nextCountry = country ?? current.country;
    let nextPhone = current.phone_number;

    if (phoneNumber !== undefined) {
        if (!nextCountry) {
            throw new AppError(
                400,
                'COUNTRY_REQUIRED',
                'Select your country before setting a phone number.'
            );
        }
        nextPhone = validateAndNormalizePhone(nextCountry, phoneNumber);
    } else if (country !== undefined && current.phone_number) {
        // Revalidate stored phone number if country changed.
        nextPhone = validateAndNormalizePhone(nextCountry, current.phone_number);
    }

    const { rows } = await pool.query(
        `
        UPDATE users
        SET
            first_name = $1,
            last_name = $2,
            country = $3,
            phone_number = $4,
            updated_at = NOW()
        WHERE id = $5
        RETURNING
            id, first_name, last_name, email, country, phone_number,
            role, email_verified, kyc_status, expected_salary_day, created_at
        `,
        [nextFirstName, nextLastName, nextCountry, nextPhone, userId]
    );

    await recordAuditLog(pool, {
        actorUserId: userId,
        actorRole: current.role,
        action: current.role === 'admin' ? 'admin.profile_updated' : 'user.profile_updated',
        targetType: 'user',
        targetId: userId,
        ipAddress,
        metadata: { updatedFields: Object.keys({ firstName, lastName, country, phoneNumber }).filter((k) => ({ firstName, lastName, country, phoneNumber })[k] !== undefined) },
    });

    return serializeUser(rows[0]);
}

export async function updateExpectedSalaryDay({ userId, expectedSalaryDay, ipAddress }) {
    const { rows } = await pool.query(
        `
        UPDATE users
        SET expected_salary_day = $1, updated_at = NOW()
        WHERE id = $2
        RETURNING
            id, first_name, last_name, email, country, phone_number,
            role, email_verified, kyc_status, expected_salary_day, created_at
        `,
        [expectedSalaryDay, userId]
    );

    if (rows.length === 0) {
        throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');
    }

    await recordAuditLog(pool, {
        actorUserId: userId,
        actorRole: rows[0].role,
        action: 'user.expected_salary_day_updated',
        targetType: 'user',
        targetId: userId,
        ipAddress,
        metadata: { expectedSalaryDay },
    });

    return serializeUser(rows[0]);
}

export async function changePassword({ userId, currentPassword, newPassword, ipAddress }) {
    const { rows } = await pool.query(
        'SELECT id, password_hash, role FROM users WHERE id = $1',
        [userId]
    );

    const userRow = rows[0];
    if (!userRow) {
        throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');
    }

    const matches = await bcrypt.compare(currentPassword, userRow.password_hash);
    if (!matches) {
        throw new AppError(401, 'INVALID_CURRENT_PASSWORD', 'Current password is incorrect.');
    }

    const newHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);

    await pool.query(
        'UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2',
        [newHash, userId]
    );

    await recordAuditLog(pool, {
        actorUserId: userId,
        actorRole: userRow.role,
        action: 'user.password_changed',
        targetType: 'user',
        targetId: userId,
        ipAddress,
    });
}
