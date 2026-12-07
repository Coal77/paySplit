import crypto from 'node:crypto';
import pool from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import {
    NIGERIA_ID_TYPES,
    INTERNATIONAL_ID_TYPES,
    parseIdentitySubmission,
} from '../validators/kycValidators.js';
import {
    lookupNigeriaBvn,
    lookupNigeriaNin,
    checkFaceLiveness,
} from './dojahService.js';
import { recordAuditLog } from './auditService.js';
import { dispatchNotification } from './notificationService.js';
import { sendKycResultEmail } from './emailService.js';

function getKycHashSecret() {
    const secret = process.env.KYC_HASH_SECRET?.trim() || process.env.JWT_SECRET?.trim();
    if (!secret) {
        throw new Error('KYC_HASH_SECRET or JWT_SECRET must be set to hash KYC identifiers.');
    }
    return secret;
}

export function hashKycIdentifier({ country, idType, idNumber }) {
    const normalized = [
        String(country || '').trim().toUpperCase(),
        String(idType || '').trim().toLowerCase(),
        String(idNumber || '').trim().toUpperCase(),
    ].join(':');

    return crypto.createHmac('sha256', getKycHashSecret()).update(normalized).digest('hex');
}

export function maskKycId(idType, idLast4) {
    const last4 = String(idLast4 || '').slice(-4);
    if (!last4) {
        return '****';
    }
    const maskLength = idType === 'bvn' || idType === 'nin' ? 7 : 4;
    return `${'*'.repeat(maskLength)}${last4}`;
}

function serializeSubmission(row) {
    if (!row) {
        return null;
    }

    const metadata = row.provider_metadata || {};
    return {
        id: row.id,
        country: row.country,
        idType: row.id_type,
        idLast4: row.id_last4,
        maskedId: maskKycId(row.id_type, row.id_last4),
        provider: row.provider,
        identityStatus: row.identity_status,
        livenessStatus: row.liveness_status,
        overallStatus: row.overall_status,
        failureReason: row.failure_reason,
        livenessProbability:
            typeof metadata?.liveness?.probability === 'number'
                ? metadata.liveness.probability
                : null,
        verifiedAt: row.verified_at,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

function buildRequirements(country) {
    const normalized = country ? String(country).trim().toUpperCase() : null;
    if (!normalized) {
        return {
            country: null,
            flow: null,
            allowedIdTypes: [],
            requiresLiveness: true,
            additionalFields: [],
        };
    }

    if (normalized === 'NG') {
        return {
            country: 'NG',
            flow: 'nigeria',
            allowedIdTypes: [...NIGERIA_ID_TYPES],
            requiresLiveness: true,
            additionalFields: [],
        };
    }

    return {
        country: normalized,
        flow: 'international',
        allowedIdTypes: [...INTERNATIONAL_ID_TYPES],
        requiresLiveness: true,
        additionalFields: ['dateOfBirth', 'address'],
    };
}

function resolveNextStep(user, submission) {
    if (!user.profileCompleted) {
        return 'Complete your profile setup (country and phone number) before starting identity verification.';
    }

    switch (user.kycStatus) {
        case 'approved':
            return 'Your identity is verified. You can now provision your dedicated salary collection account and activate split rules.';
        case 'pending_review':
            return 'Your verification has been submitted and is currently pending review.';
        case 'in_progress':
            if (submission?.identity_status === 'verified') {
                return 'Complete the liveness check to finish your identity verification.';
            }
            return 'Continue your identity verification.';
        case 'action_required':
            if (submission?.identity_status === 'verified' && submission?.liveness_status === 'failed') {
                return 'Retry the liveness check in good lighting. You do not need to re-enter your identity number.';
            }
            return 'Review the failure reason and resubmit your identity verification details.';
        case 'rejected':
            return 'Your previous verification was rejected. Please resubmit valid identity details to try again.';
        case 'reverification_required':
            return 'Re-verification is required. Please submit your identity details again.';
        case 'not_started':
        default:
            return user.country === 'NG'
                ? 'Verify your identity using either your BVN or NIN, then complete a quick liveness check.'
                : 'Submit your government-issued ID details, then complete a quick liveness check.';
    }
}

async function fetchLatestSubmission(executor, userId) {
    const { rows } = await executor.query(
        `
        SELECT
            id,
            user_id,
            country,
            id_type,
            id_last4,
            id_hash,
            provider,
            provider_reference,
            identity_status,
            liveness_status,
            overall_status,
            failure_reason,
            provider_metadata,
            verified_at,
            created_at,
            updated_at
        FROM kyc_submissions
        WHERE user_id = $1
        ORDER BY created_at DESC
        LIMIT 1
        `,
        [userId]
    );

    return rows[0] || null;
}

export async function getKycStatusForUser(user) {
    const latest = await fetchLatestSubmission(pool, user.id);

    return {
        kycStatus: user.kycStatus,
        profileCompleted: user.profileCompleted,
        country: user.country,
        canPerformFinancialActions: user.canPerformFinancialActions,
        requirements: buildRequirements(user.country),
        nextStep: resolveNextStep(user, latest),
        submission: serializeSubmission(latest),
    };
}

export async function submitIdentityVerification({ user, body, ipAddress = null }) {
    if (!user.profileCompleted || !user.country) {
        throw new AppError(
            400,
            'PROFILE_INCOMPLETE',
            'Please complete your profile setup (country and phone number) before starting identity verification.'
        );
    }

    if (user.kycStatus === 'approved') {
        throw new AppError(
            409,
            'KYC_ALREADY_APPROVED',
            'Your identity has already been verified.'
        );
    }

    if (user.kycStatus === 'pending_review') {
        throw new AppError(
            409,
            'KYC_PENDING_REVIEW',
            'Your verification is already pending review. Please wait for the review result.'
        );
    }

    const country = String(user.country).trim().toUpperCase();
    const parsed = parseIdentitySubmission(country, body);
    const idHash = hashKycIdentifier({
        country,
        idType: parsed.idType,
        idNumber: parsed.idNumber,
    });
    const idLast4 = parsed.idNumber.slice(-4);

    // Prevent another account from claiming an identity already approved on PaySplit.
    const { rows: existingApprovedRows } = await pool.query(
        `
        SELECT id
        FROM kyc_submissions
        WHERE id_hash = $1
            AND user_id <> $2
            AND overall_status = 'approved'
        LIMIT 1
        `,
        [idHash, user.id]
    );

    if (existingApprovedRows.length > 0) {
        throw new AppError(
            409,
            'KYC_ID_ALREADY_USED',
            'This identity document is already linked to another verified PaySplit account.'
        );
    }

    let identityStatus = 'verified';
    let overallStatus = 'in_progress';
    let failureReason = null;
    let providerReference = `dojah_${parsed.idType}_${crypto.randomUUID()}`;
    let providerMetadata = {};

    // Run third-party Dojah verification outside any DB transaction.
    if (country === 'NG') {
        try {
            const lookup =
                parsed.idType === 'bvn'
                    ? await lookupNigeriaBvn(parsed.idNumber)
                    : await lookupNigeriaNin(parsed.idNumber);

            providerMetadata = {
                flow: 'nigeria',
                providerCustomerId: lookup.providerReference,
                verifiedProfile: {
                    firstName: lookup.firstName,
                    lastName: lookup.lastName,
                    middleName: lookup.middleName,
                    dateOfBirth: lookup.dateOfBirth,
                    gender: lookup.gender,
                },
                livenessAttempts: 0,
            };
        } catch (err) {
            // Only persist a failed KYC attempt when the provider explicitly rejected the ID.
            // Transient network/auth/rate-limit errors (502/503) are rethrown so the user can retry cleanly.
            if (err instanceof AppError && err.code === 'KYC_VERIFICATION_FAILED') {
                identityStatus = 'failed';
                overallStatus = 'action_required';
                failureReason = err.message;
                providerMetadata = {
                    flow: 'nigeria',
                    providerError: err.details || null,
                    livenessAttempts: 0,
                };
            } else {
                throw err;
            }
        }
    } else {
        providerReference = `intl_${parsed.idType}_${crypto.randomUUID()}`;
        providerMetadata = {
            flow: 'international',
            dateOfBirth: parsed.dateOfBirth,
            addressLength: parsed.address.length,
            requiresManualReview: true,
            livenessAttempts: 0,
        };
    }

    const nextUserKycStatus = identityStatus === 'verified' ? 'in_progress' : 'action_required';

    const client = await pool.connect();
    let submissionRow;
    try {
        await client.query('BEGIN');

        const { rows } = await client.query(
            `
            INSERT INTO kyc_submissions (
                user_id,
                country,
                id_type,
                id_last4,
                id_hash,
                provider,
                provider_reference,
                identity_status,
                liveness_status,
                overall_status,
                failure_reason,
                provider_metadata
            )
            VALUES ($1, $2, $3, $4, $5, 'dojah', $6, $7, 'not_started', $8, $9, $10::jsonb)
            RETURNING
                id,
                user_id,
                country,
                id_type,
                id_last4,
                id_hash,
                provider,
                provider_reference,
                identity_status,
                liveness_status,
                overall_status,
                failure_reason,
                provider_metadata,
                verified_at,
                created_at,
                updated_at
            `,
            [
                user.id,
                country,
                parsed.idType,
                idLast4,
                idHash,
                providerReference,
                identityStatus,
                overallStatus,
                failureReason,
                JSON.stringify(providerMetadata),
            ]
        );
        submissionRow = rows[0];

        await client.query(
            `
            UPDATE users
            SET kyc_status = $1, updated_at = NOW()
            WHERE id = $2
            `,
            [nextUserKycStatus, user.id]
        );

        await recordAuditLog(client, {
            actorUserId: user.id,
            actorRole: user.role,
            action:
                identityStatus === 'verified'
                    ? 'kyc.identity_verified'
                    : 'kyc.identity_failed',
            targetType: 'kyc_submission',
            targetId: submissionRow.id,
            ipAddress,
            metadata: {
                country,
                idType: parsed.idType,
                idLast4,
                provider: 'dojah',
                overallStatus,
                failureReason,
            },
        });

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }

    const updatedUserView = { ...user, kycStatus: nextUserKycStatus };
    const nextStep = resolveNextStep(updatedUserView, submissionRow);
    const serialized = serializeSubmission(submissionRow);

    if (identityStatus === 'failed') {
        await dispatchNotification({
            userId: user.id,
            eventType: 'kyc_result',
            eventKey: `kyc_result:${submissionRow.id}:identity_failed`,
            title: 'Identity verification requires action',
            message: `${failureReason} ${nextStep}`,
            mandatory: true,
            sendEmailFn: () =>
                sendKycResultEmail({
                    to: user.email,
                    firstName: user.firstName,
                    status: 'action_required',
                    nextStep,
                }),
        });

        throw new AppError(400, 'KYC_VERIFICATION_FAILED', failureReason, {
            kycStatus: nextUserKycStatus,
            nextStep,
            submission: serialized,
        });
    }

    return {
        kycStatus: nextUserKycStatus,
        canPerformFinancialActions: false,
        nextStep,
        submission: serialized,
    };
}

export async function submitLivenessCheck({ user, image, ipAddress = null }) {
    if (user.kycStatus === 'approved') {
        throw new AppError(
            409,
            'KYC_ALREADY_APPROVED',
            'Your identity has already been verified.'
        );
    }

    if (user.kycStatus === 'pending_review') {
        throw new AppError(
            409,
            'KYC_PENDING_REVIEW',
            'Your verification is already pending review.'
        );
    }

    const latest = await fetchLatestSubmission(pool, user.id);
    if (!latest || latest.identity_status !== 'verified') {
        throw new AppError(
            400,
            'KYC_IDENTITY_REQUIRED',
            'Please complete identity verification (BVN, NIN, or ID document) before running the liveness check.'
        );
    }

    let livenessPassed = false;
    let livenessProbability = null;
    let livenessFailureReason = null;
    let livenessDetails = {};

    // Run Dojah liveness check outside any DB transaction.
    try {
        const result = await checkFaceLiveness(image);
        livenessPassed = Boolean(result.passed);
        livenessProbability = result.livenessProbability;
        livenessDetails = {
            passed: livenessPassed,
            probability: livenessProbability,
            faceDetected: result.rawEntity?.face?.face_detected ?? null,
            multifaceDetected: result.rawEntity?.face?.multiface_detected ?? null,
            checkedAt: new Date().toISOString(),
        };

        if (!livenessPassed) {
            livenessFailureReason =
                'Liveness verification did not pass. Please ensure good lighting, look directly at the camera, and try again.';
        }
    } catch (err) {
        if (err instanceof AppError && err.code === 'KYC_VERIFICATION_FAILED') {
            livenessPassed = false;
            livenessFailureReason =
                err.message ||
                'Liveness verification could not confirm a live face. Please try again in clear lighting.';
            livenessDetails = {
                passed: false,
                probability: null,
                error: err.details || null,
                checkedAt: new Date().toISOString(),
            };
        } else {
            throw err;
        }
    }

    const existingMetadata = latest.provider_metadata || {};
    const attemptNumber = Number(existingMetadata.livenessAttempts || 0) + 1;
    const isNigeriaFlow = latest.country === 'NG';

    const nextLivenessStatus = livenessPassed ? 'verified' : 'failed';
    const nextOverallStatus = livenessPassed
        ? isNigeriaFlow
            ? 'approved'
            : 'pending_review'
        : 'action_required';
    const nextFailureReason = livenessPassed ? null : livenessFailureReason;
    const mergedMetadata = {
        ...existingMetadata,
        livenessAttempts: attemptNumber,
        liveness: livenessDetails,
    };

    const client = await pool.connect();
    let updatedSubmission;
    try {
        await client.query('BEGIN');

        const { rows } = await client.query(
            `
            UPDATE kyc_submissions
            SET
                liveness_status = $1,
                overall_status = $2,
                failure_reason = $3,
                provider_metadata = $4::jsonb,
                verified_at = CASE WHEN $5::boolean THEN NOW() ELSE verified_at END,
                updated_at = NOW()
            WHERE id = $6
            RETURNING
                id,
                user_id,
                country,
                id_type,
                id_last4,
                id_hash,
                provider,
                provider_reference,
                identity_status,
                liveness_status,
                overall_status,
                failure_reason,
                provider_metadata,
                verified_at,
                created_at,
                updated_at
            `,
            [
                nextLivenessStatus,
                nextOverallStatus,
                nextFailureReason,
                JSON.stringify(mergedMetadata),
                nextOverallStatus === 'approved',
                latest.id,
            ]
        );
        updatedSubmission = rows[0];

        await client.query(
            `
            UPDATE users
            SET kyc_status = $1, updated_at = NOW()
            WHERE id = $2
            `,
            [nextOverallStatus, user.id]
        );

        await recordAuditLog(client, {
            actorUserId: user.id,
            actorRole: user.role,
            action:
                nextOverallStatus === 'approved'
                    ? 'kyc.approved'
                    : nextOverallStatus === 'pending_review'
                      ? 'kyc.pending_review'
                      : 'kyc.liveness_failed',
            targetType: 'kyc_submission',
            targetId: updatedSubmission.id,
            ipAddress,
            metadata: {
                country: updatedSubmission.country,
                idType: updatedSubmission.id_type,
                attemptNumber,
                livenessPassed,
                livenessProbability,
                overallStatus: nextOverallStatus,
            },
        });

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }

    const updatedUserView = {
        ...user,
        kycStatus: nextOverallStatus,
        canPerformFinancialActions: Boolean(user.emailVerified && nextOverallStatus === 'approved'),
    };
    const nextStep = resolveNextStep(updatedUserView, updatedSubmission);
    const serialized = serializeSubmission(updatedSubmission);

    const notificationTitle =
        nextOverallStatus === 'approved'
            ? 'Identity verification approved'
            : nextOverallStatus === 'pending_review'
              ? 'Identity verification pending review'
              : 'Liveness verification requires retry';

    const notificationMessage =
        nextOverallStatus === 'approved'
            ? 'Your PaySplit KYC verification is approved. You can now provision your salary account and activate split rules.'
            : nextOverallStatus === 'pending_review'
              ? 'Your liveness check passed. Your international verification documents are now pending review.'
              : `${nextFailureReason} ${nextStep}`;

    await dispatchNotification({
        userId: user.id,
        eventType: 'kyc_result',
        eventKey: `kyc_result:${updatedSubmission.id}:${nextOverallStatus}:attempt_${attemptNumber}`,
        title: notificationTitle,
        message: notificationMessage,
        mandatory: true,
        sendEmailFn: () =>
            sendKycResultEmail({
                to: user.email,
                firstName: user.firstName,
                status: nextOverallStatus,
                nextStep,
            }),
    });

    if (!livenessPassed) {
        throw new AppError(422, 'KYC_LIVENESS_FAILED', nextFailureReason, {
            kycStatus: nextOverallStatus,
            canPerformFinancialActions: false,
            nextStep,
            submission: serialized,
        });
    }

    return {
        kycStatus: nextOverallStatus,
        canPerformFinancialActions: nextOverallStatus === 'approved',
        nextStep,
        submission: serialized,
    };
}
