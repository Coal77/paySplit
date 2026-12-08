import crypto from 'node:crypto';
import pool from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import { getLedgerAccountSummary } from '../utils/ledgerBalance.js';
import { maskAccountNumber, sendKycResultEmail } from './emailService.js';
import { maskKycId } from './kycService.js';
import { listWallets } from './walletService.js';
import { listBeneficiaries } from './beneficiaryService.js';
import { listSplitRules } from './splitRuleService.js';
import {
    listSplitExecutions,
    getSplitExecutionDetail,
    ingestConfirmedSalaryPayment,
} from './splitExecutionService.js';
import { recordAuditLog } from './auditService.js';
import { dispatchNotification } from './notificationService.js';

function isLivePaymentProviderActive() {
    const key = process.env.PAYSTACK_SECRET_KEY?.trim() || '';
    return key.startsWith('sk_live_');
}

function computePayInEligibility(row) {
    if (!row.is_active) {
        return { isEligibleForPayIn: false, ineligibilityReason: 'User account is inactive.' };
    }
    if (!row.email_verified) {
        return { isEligibleForPayIn: false, ineligibilityReason: 'Email address is not verified.' };
    }
    if (row.kyc_status !== 'approved') {
        return {
            isEligibleForPayIn: false,
            ineligibilityReason: `KYC status is "${row.kyc_status}" (approval required).`,
        };
    }
    if (!row.salary_account_id || row.salary_account_status !== 'active') {
        return {
            isEligibleForPayIn: false,
            ineligibilityReason: 'Salary collection account has not been provisioned yet.',
        };
    }
    return { isEligibleForPayIn: true, ineligibilityReason: null };
}

function serializeAdminUserRow(row) {
    const eligibility = computePayInEligibility(row);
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
        isActive: row.is_active,
        salaryAccount: row.salary_account_id
            ? {
                  id: row.salary_account_id,
                  accountNumber: row.salary_account_number,
                  bankName: row.salary_bank_name,
                  status: row.salary_account_status,
                  provider: row.salary_provider,
              }
            : null,
        ...eligibility,
        createdAt: row.created_at,
    };
}

export async function getAdminOverview() {
    const [userCountsRes, salaryAggRes, recentRunsRes] = await Promise.all([
        pool.query(
            `
            SELECT
                COUNT(*) FILTER (WHERE u.role = 'user')::int AS total_registered_users,
                COUNT(*) FILTER (WHERE u.role = 'user' AND u.kyc_status = 'approved')::int AS verified_users,
                COUNT(*) FILTER (WHERE u.role = 'user' AND u.kyc_status <> 'approved')::int AS unverified_users,
                COUNT(*) FILTER (WHERE u.role = 'user' AND u.kyc_status = 'pending_review')::int AS pending_review_kyc,
                COUNT(*) FILTER (
                    WHERE u.role = 'user'
                        AND u.is_active = TRUE
                        AND u.email_verified = TRUE
                        AND u.kyc_status = 'approved'
                        AND sa.id IS NOT NULL
                        AND sa.status = 'active'
                )::int AS eligible_for_payin
            FROM users u
            LEFT JOIN salary_accounts sa ON sa.user_id = u.id
            `
        ),
        pool.query(
            `
            SELECT
                COALESCE(SUM(CASE WHEN status = 'confirmed' THEN amount_kobo ELSE 0 END), 0)::bigint AS total_salary_paid_kobo,
                COALESCE(SUM(CASE WHEN status = 'confirmed' AND source = 'provider_webhook' THEN amount_kobo ELSE 0 END), 0)::bigint AS live_salary_paid_kobo,
                COALESCE(SUM(CASE WHEN status = 'confirmed' AND source = 'admin_test' THEN amount_kobo ELSE 0 END), 0)::bigint AS admin_test_salary_paid_kobo,
                COUNT(*) FILTER (WHERE status = 'confirmed')::int AS total_confirmed_salary_count,
                COUNT(*) FILTER (WHERE source = 'admin_test')::int AS total_admin_test_runs
            FROM salary_payments
            `
        ),
        pool.query(
            `
            SELECT
                sp.id,
                sp.user_id,
                sp.amount_kobo,
                sp.currency,
                sp.provider,
                sp.provider_reference,
                sp.source,
                sp.status,
                sp.received_at,
                u.first_name AS user_first_name,
                u.last_name AS user_last_name,
                u.email AS user_email,
                adm.first_name AS admin_first_name,
                adm.last_name AS admin_last_name,
                se.id AS split_execution_id,
                se.status AS split_status,
                se.allocated_wallets_kobo,
                se.allocated_beneficiaries_kobo,
                se.remaining_kobo
            FROM salary_payments sp
            INNER JOIN users u ON u.id = sp.user_id
            LEFT JOIN users adm ON adm.id = sp.initiated_by_admin_id
            LEFT JOIN split_executions se
                ON se.salary_payment_id = sp.id AND se.trigger_type = 'automatic'
            WHERE sp.source = 'admin_test'
            ORDER BY sp.received_at DESC
            LIMIT 10
            `
        ),
    ]);

    const uc = userCountsRes.rows[0] || {};
    const sa = salaryAggRes.rows[0] || {};

    const liveProviderActive = isLivePaymentProviderActive();

    return {
        environment: {
            paymentMode: liveProviderActive ? 'live' : 'sandbox',
            adminTestPayInEnabled: !liveProviderActive,
        },
        metrics: {
            totalRegisteredUsers: uc.total_registered_users || 0,
            verifiedUsersCount: uc.verified_users || 0,
            unverifiedUsersCount: uc.unverified_users || 0,
            pendingReviewKycCount: uc.pending_review_kyc || 0,
            eligibleForPayInCount: uc.eligible_for_payin || 0,
            totalConfirmedSalaryPaidKobo: Number(sa.total_salary_paid_kobo || 0),
            liveSalaryPaidKobo: Number(sa.live_salary_paid_kobo || 0),
            adminTestSalaryPaidKobo: Number(sa.admin_test_salary_paid_kobo || 0),
            totalConfirmedSalaryCount: sa.total_confirmed_salary_count || 0,
            totalAdminTestRuns: sa.total_admin_test_runs || 0,
        },
        recentAdminRuns: recentRunsRes.rows.map((r) => ({
            id: r.id,
            userId: r.user_id,
            userName: `${r.user_first_name} ${r.user_last_name}`,
            userEmail: r.user_email,
            initiatedByAdmin: r.admin_first_name
                ? `${r.admin_first_name} ${r.admin_last_name}`
                : null,
            amountKobo: Number(r.amount_kobo),
            currency: r.currency,
            provider: r.provider,
            providerReference: r.provider_reference,
            status: r.status,
            splitExecutionId: r.split_execution_id || null,
            splitStatus: r.split_status || null,
            allocatedWalletsKobo: Number(r.allocated_wallets_kobo || 0),
            allocatedBeneficiariesKobo: Number(r.allocated_beneficiaries_kobo || 0),
            remainingKobo: Number(r.remaining_kobo || 0),
            receivedAt: r.received_at,
        })),
    };
}

export async function listAdminUsers({
    search = null,
    kycStatus = null,
    eligibleOnly = false,
    limit = 25,
    offset = 0,
} = {}) {
    const safeLimit = Math.min(Math.max(Number(limit) || 25, 1), 100);
    const safeOffset = Math.max(Number(offset) || 0, 0);

    const clauses = [`u.role = 'user'`];
    const params = [];
    let idx = 1;

    if (search && String(search).trim()) {
        const pattern = `%${String(search).trim()}%`;
        clauses.push(
            `(u.first_name ILIKE $${idx} OR u.last_name ILIKE $${idx} OR u.email ILIKE $${idx} OR COALESCE(sa.account_number, '') ILIKE $${idx})`
        );
        params.push(pattern);
        idx += 1;
    }

    if (kycStatus && String(kycStatus).trim()) {
        clauses.push(`u.kyc_status = $${idx}`);
        params.push(String(kycStatus).trim().toLowerCase());
        idx += 1;
    }

    if (eligibleOnly) {
        clauses.push(
            `u.is_active = TRUE AND u.email_verified = TRUE AND u.kyc_status = 'approved' AND sa.id IS NOT NULL AND sa.status = 'active'`
        );
    }

    const whereSql = clauses.join(' AND ');

    const [{ rows }, { rows: countRows }] = await Promise.all([
        pool.query(
            `
            SELECT
                u.id,
                u.first_name,
                u.last_name,
                u.email,
                u.country,
                u.phone_number,
                u.role,
                u.email_verified,
                u.kyc_status,
                u.expected_salary_day,
                u.is_active,
                u.created_at,
                sa.id AS salary_account_id,
                sa.account_number AS salary_account_number,
                sa.bank_name AS salary_bank_name,
                sa.status AS salary_account_status,
                sa.provider AS salary_provider
            FROM users u
            LEFT JOIN salary_accounts sa ON sa.user_id = u.id
            WHERE ${whereSql}
            ORDER BY u.created_at DESC
            LIMIT $${idx} OFFSET $${idx + 1}
            `,
            [...params, safeLimit, safeOffset]
        ),
        pool.query(
            `
            SELECT COUNT(*)::int AS total_count
            FROM users u
            LEFT JOIN salary_accounts sa ON sa.user_id = u.id
            WHERE ${whereSql}
            `,
            params
        ),
    ]);

    return {
        users: rows.map(serializeAdminUserRow),
        pagination: {
            limit: safeLimit,
            offset: safeOffset,
            totalCount: countRows[0]?.total_count || 0,
            count: rows.length,
        },
    };
}

export async function getAdminUserDetail(userId) {
    const { rows } = await pool.query(
        `
        SELECT
            u.id,
            u.first_name,
            u.last_name,
            u.email,
            u.country,
            u.phone_number,
            u.role,
            u.email_verified,
            u.kyc_status,
            u.expected_salary_day,
            u.is_active,
            u.created_at,
            sa.id AS salary_account_id,
            sa.account_number AS salary_account_number,
            sa.account_name AS salary_account_name,
            sa.bank_name AS salary_bank_name,
            sa.status AS salary_account_status,
            sa.provider AS salary_provider,
            la.id AS salary_ledger_account_id
        FROM users u
        LEFT JOIN salary_accounts sa ON sa.user_id = u.id
        LEFT JOIN ledger_accounts la
            ON la.salary_account_id = sa.id AND la.account_type = 'salary_collection'
        WHERE u.id = $1
        LIMIT 1
        `,
        [userId]
    );

    const row = rows[0];
    if (!row) {
        throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');
    }

    const userObj = {
        id: row.id,
        emailVerified: row.email_verified,
        kycStatus: row.kyc_status,
    };

    const [
        salaryBalance,
        kycRowsRes,
        wallets,
        beneficiaries,
        splitRulesRes,
        salaryPaymentsRes,
        splitExecutionsRes,
    ] = await Promise.all([
        row.salary_ledger_account_id
            ? getLedgerAccountSummary(pool, row.salary_ledger_account_id)
            : Promise.resolve(null),
        pool.query(
            `
            SELECT
                id,
                country,
                id_type,
                id_last4,
                provider,
                identity_status,
                liveness_status,
                overall_status,
                failure_reason,
                verified_at,
                created_at
            FROM kyc_submissions
            WHERE user_id = $1
            ORDER BY created_at DESC
            LIMIT 5
            `,
            [userId]
        ),
        listWallets(userId),
        listBeneficiaries(userId),
        listSplitRules(userObj, { status: 'all' }),
        pool.query(
            `
            SELECT
                sp.*,
                se.id AS split_execution_id,
                se.status AS split_status
            FROM salary_payments sp
            LEFT JOIN split_executions se
                ON se.salary_payment_id = sp.id AND se.trigger_type = 'automatic'
            WHERE sp.user_id = $1
            ORDER BY sp.received_at DESC
            LIMIT 20
            `,
            [userId]
        ),
        listSplitExecutions(userId, { limit: 20, offset: 0 }),
    ]);

    const serializedUser = serializeAdminUserRow(row);
    if (serializedUser.salaryAccount && salaryBalance) {
        serializedUser.salaryAccount = {
            ...serializedUser.salaryAccount,
            accountName: row.salary_account_name,
            postedBalanceKobo: salaryBalance.postedBalanceKobo,
            availableBalanceKobo: salaryBalance.availableBalanceKobo,
            pendingOutflowKobo: salaryBalance.pendingOutflowKobo,
        };
    }

    return {
        user: serializedUser,
        kycSubmissions: kycRowsRes.rows.map((k) => ({
            id: k.id,
            country: k.country,
            idType: k.id_type,
            maskedId: maskKycId(k.id_type, k.id_last4),
            provider: k.provider,
            identityStatus: k.identity_status,
            livenessStatus: k.liveness_status,
            overallStatus: k.overall_status,
            failureReason: k.failure_reason,
            verifiedAt: k.verified_at,
            createdAt: k.created_at,
        })),
        wallets,
        beneficiaries,
        splitRules: splitRulesRes.rules,
        salaryTransactions: salaryPaymentsRes.rows.map((sp) => ({
            id: sp.id,
            amountKobo: Number(sp.amount_kobo),
            currency: sp.currency,
            provider: sp.provider,
            providerReference: sp.provider_reference,
            source: sp.source,
            status: sp.status,
            splitExecutionId: sp.split_execution_id || null,
            splitStatus: sp.split_status || null,
            receivedAt: sp.received_at,
        })),
        splitExecutions: splitExecutionsRes.executions,
    };
}

export async function reviewUserKyc({ adminUser, targetUserId, decision, reason = null, ipAddress = null }) {
    const client = await pool.connect();
    let targetUser;
    let updatedSubmission;
    const nextStatus = decision === 'approve' ? 'approved' : 'rejected';

    try {
        await client.query('BEGIN');

        const { rows: userRows } = await client.query(
            `
            SELECT id, first_name, last_name, email, kyc_status
            FROM users
            WHERE id = $1 AND role = 'user'
            FOR UPDATE
            `,
            [targetUserId]
        );
        targetUser = userRows[0];
        if (!targetUser) {
            throw new AppError(404, 'USER_NOT_FOUND', 'Customer user not found.');
        }

        const { rows: subRows } = await client.query(
            `
            SELECT *
            FROM kyc_submissions
            WHERE user_id = $1
            ORDER BY created_at DESC
            LIMIT 1
            FOR UPDATE
            `,
            [targetUserId]
        );
        const latestSub = subRows[0];
        if (!latestSub) {
            throw new AppError(400, 'KYC_SUBMISSION_NOT_FOUND', 'This user has no KYC submission to review.');
        }

        if (latestSub.overall_status === 'approved' && decision === 'approve') {
            throw new AppError(409, 'KYC_ALREADY_APPROVED', 'This user is already KYC approved.');
        }

        const { rows: updatedRows } = await client.query(
            `
            UPDATE kyc_submissions
            SET
                overall_status = $1,
                failure_reason = $2,
                verified_at = CASE WHEN $3::boolean THEN NOW() ELSE verified_at END,
                updated_at = NOW()
            WHERE id = $4
            RETURNING *
            `,
            [nextStatus, decision === 'reject' ? reason : null, decision === 'approve', latestSub.id]
        );
        updatedSubmission = updatedRows[0];

        await client.query(
            `UPDATE users SET kyc_status = $1, updated_at = NOW() WHERE id = $2`,
            [nextStatus, targetUserId]
        );

        await recordAuditLog(client, {
            actorUserId: adminUser.id,
            actorRole: 'admin',
            action: decision === 'approve' ? 'admin.kyc_approved' : 'admin.kyc_rejected',
            targetType: 'kyc_submission',
            targetId: updatedSubmission.id,
            ipAddress,
            metadata: {
                targetUserId,
                previousStatus: latestSub.overall_status,
                nextStatus,
                reason,
            },
        });

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }

    const nextStep =
        nextStatus === 'approved'
            ? 'Your identity is verified. You can now provision your dedicated salary collection account and activate split rules.'
            : `Your verification was rejected: ${reason}. Please resubmit valid identity details.`;

    await dispatchNotification({
        userId: targetUser.id,
        eventType: 'kyc_result',
        eventKey: `kyc_result:admin_review:${updatedSubmission.id}:${nextStatus}`,
        title:
            nextStatus === 'approved'
                ? 'Identity verification approved'
                : 'Identity verification rejected',
        message: nextStep,
        mandatory: true,
        sendEmailFn: () =>
            sendKycResultEmail({
                to: targetUser.email,
                firstName: targetUser.first_name,
                status: nextStatus,
                nextStep,
            }),
    });

    return {
        userId: targetUser.id,
        kycStatus: nextStatus,
        submissionId: updatedSubmission.id,
        reason: decision === 'reject' ? reason : null,
    };
}

export async function listAdminSalaryTransactions({
    userId = null,
    status = null,
    source = null,
    search = null,
    from = null,
    to = null,
    limit = 25,
    offset = 0,
} = {}) {
    const safeLimit = Math.min(Math.max(Number(limit) || 25, 1), 100);
    const safeOffset = Math.max(Number(offset) || 0, 0);

    const clauses = ['1 = 1'];
    const params = [];
    let idx = 1;

    if (userId) {
        clauses.push(`sp.user_id = $${idx}`);
        params.push(userId);
        idx += 1;
    }
    if (status) {
        clauses.push(`sp.status = $${idx}`);
        params.push(String(status).trim().toLowerCase());
        idx += 1;
    }
    if (source) {
        clauses.push(`sp.source = $${idx}`);
        params.push(String(source).trim().toLowerCase());
        idx += 1;
    }
    if (from) {
        clauses.push(`sp.received_at >= $${idx}::timestamptz`);
        params.push(new Date(`${from}T00:00:00.000Z`).toISOString());
        idx += 1;
    }
    if (to) {
        clauses.push(`sp.received_at <= $${idx}::timestamptz`);
        params.push(new Date(`${to}T23:59:59.999Z`).toISOString());
        idx += 1;
    }
    if (search && String(search).trim()) {
        const pattern = `%${String(search).trim()}%`;
        clauses.push(
            `(u.first_name ILIKE $${idx} OR u.last_name ILIKE $${idx} OR u.email ILIKE $${idx} OR sp.provider_reference ILIKE $${idx})`
        );
        params.push(pattern);
        idx += 1;
    }

    const whereSql = clauses.join(' AND ');

    const [{ rows }, { rows: countRows }] = await Promise.all([
        pool.query(
            `
            SELECT
                sp.*,
                u.first_name AS user_first_name,
                u.last_name AS user_last_name,
                u.email AS user_email,
                sa.account_number AS salary_account_number,
                sa.bank_name AS salary_bank_name,
                adm.first_name AS admin_first_name,
                adm.last_name AS admin_last_name,
                se.id AS split_execution_id,
                se.status AS split_status,
                se.allocated_wallets_kobo,
                se.allocated_beneficiaries_kobo,
                se.remaining_kobo
            FROM salary_payments sp
            INNER JOIN users u ON u.id = sp.user_id
            INNER JOIN salary_accounts sa ON sa.id = sp.salary_account_id
            LEFT JOIN users adm ON adm.id = sp.initiated_by_admin_id
            LEFT JOIN split_executions se
                ON se.salary_payment_id = sp.id AND se.trigger_type = 'automatic'
            WHERE ${whereSql}
            ORDER BY sp.received_at DESC
            LIMIT $${idx} OFFSET $${idx + 1}
            `,
            [...params, safeLimit, safeOffset]
        ),
        pool.query(
            `
            SELECT COUNT(*)::int AS total_count
            FROM salary_payments sp
            INNER JOIN users u ON u.id = sp.user_id
            WHERE ${whereSql}
            `,
            params
        ),
    ]);

    return {
        salaryTransactions: rows.map((r) => ({
            id: r.id,
            userId: r.user_id,
            userName: `${r.user_first_name} ${r.user_last_name}`,
            userEmail: r.user_email,
            salaryAccount: {
                bankName: r.salary_bank_name,
                maskedAccountNumber: maskAccountNumber(r.salary_account_number),
            },
            amountKobo: Number(r.amount_kobo),
            currency: r.currency,
            provider: r.provider,
            providerReference: r.provider_reference,
            source: r.source,
            initiatedByAdmin: r.admin_first_name
                ? `${r.admin_first_name} ${r.admin_last_name}`
                : null,
            status: r.status,
            splitExecutionId: r.split_execution_id || null,
            splitStatus: r.split_status || null,
            allocatedWalletsKobo: Number(r.allocated_wallets_kobo || 0),
            allocatedBeneficiariesKobo: Number(r.allocated_beneficiaries_kobo || 0),
            remainingKobo: Number(r.remaining_kobo || 0),
            receivedAt: r.received_at,
        })),
        pagination: {
            limit: safeLimit,
            offset: safeOffset,
            totalCount: countRows[0]?.total_count || 0,
            count: rows.length,
        },
    };
}

export async function getAdminSalaryTransactionDetail(salaryPaymentId) {
    const { rows } = await pool.query(
        `
        SELECT
            sp.*,
            u.first_name AS user_first_name,
            u.last_name AS user_last_name,
            u.email AS user_email,
            sa.account_number AS salary_account_number,
            sa.account_name AS salary_account_name,
            sa.bank_name AS salary_bank_name,
            adm.first_name AS admin_first_name,
            adm.last_name AS admin_last_name,
            adm.email AS admin_email,
            se.id AS split_execution_id
        FROM salary_payments sp
        INNER JOIN users u ON u.id = sp.user_id
        INNER JOIN salary_accounts sa ON sa.id = sp.salary_account_id
        LEFT JOIN users adm ON adm.id = sp.initiated_by_admin_id
        LEFT JOIN split_executions se
            ON se.salary_payment_id = sp.id AND se.trigger_type = 'automatic'
        WHERE sp.id = $1
        LIMIT 1
        `,
        [salaryPaymentId]
    );

    const row = rows[0];
    if (!row) {
        throw new AppError(404, 'SALARY_TRANSACTION_NOT_FOUND', 'Salary transaction not found.');
    }

    const splitExecution = row.split_execution_id
        ? await getSplitExecutionDetail(row.user_id, row.split_execution_id)
        : null;

    return {
        salaryTransaction: {
            id: row.id,
            userId: row.user_id,
            userName: `${row.user_first_name} ${row.user_last_name}`,
            userEmail: row.user_email,
            salaryAccount: {
                accountNumber: row.salary_account_number,
                accountName: row.salary_account_name,
                bankName: row.salary_bank_name,
            },
            amountKobo: Number(row.amount_kobo),
            currency: row.currency,
            provider: row.provider,
            providerReference: row.provider_reference,
            source: row.source,
            initiatedByAdmin: row.admin_first_name
                ? {
                      id: row.initiated_by_admin_id,
                      name: `${row.admin_first_name} ${row.admin_last_name}`,
                      email: row.admin_email,
                  }
                : null,
            status: row.status,
            receivedAt: row.received_at,
        },
        splitExecution,
    };
}

export async function initiateAdminSalaryPayIn({
    adminUser,
    targetUserId,
    amountKobo,
    note = null,
    idempotencyKey = null,
    ipAddress = null,
}) {
    if (isLivePaymentProviderActive()) {
        throw new AppError(
            403,
            'ADMIN_TEST_PAYIN_DISABLED_IN_LIVE_MODE',
            'Admin test salary pay-ins are disabled when live Paystack credentials are active.'
        );
    }

    const { rows } = await pool.query(
        `
        SELECT
            u.id,
            u.first_name,
            u.last_name,
            u.email,
            u.role,
            u.is_active,
            u.email_verified,
            u.kyc_status,
            sa.id AS salary_account_id,
            sa.status AS salary_account_status
        FROM users u
        LEFT JOIN salary_accounts sa ON sa.user_id = u.id
        WHERE u.id = $1
        LIMIT 1
        `,
        [targetUserId]
    );

    const target = rows[0];
    if (!target || target.role !== 'user') {
        throw new AppError(404, 'USER_NOT_FOUND', 'Selected customer account was not found.');
    }

    const eligibility = computePayInEligibility(target);
    if (!eligibility.isEligibleForPayIn) {
        throw new AppError(
            400,
            'USER_NOT_ELIGIBLE_FOR_PAYIN',
            `User is not eligible for salary pay-in: ${eligibility.ineligibilityReason}`,
            eligibility
        );
    }

    const providerReference = idempotencyKey
        ? `admin_payin_${idempotencyKey}`
        : `admin_payin_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

    const result = await ingestConfirmedSalaryPayment({
        userId: target.id,
        amountKobo,
        provider: 'paystack_sandbox_payin',
        providerReference,
        source: 'admin_test',
        initiatedByAdminId: adminUser.id,
        ipAddress,
    });

    if (result.created) {
        await recordAuditLog(pool, {
            actorUserId: adminUser.id,
            actorRole: 'admin',
            action: 'admin.salary_payin_initiated',
            targetType: 'salary_payment',
            targetId: result.salaryPayment.id,
            ipAddress,
            metadata: {
                targetUserId: target.id,
                amountKobo,
                note,
                providerReference,
                splitExecutionId: result.splitExecution?.id || null,
                splitStatus: result.splitExecution?.status || null,
            },
        });
    }

    return {
        created: result.created,
        isSandboxTestRun: true,
        salaryPayment: result.salaryPayment,
        splitExecution: result.splitExecution,
    };
}

export async function listAuditLogs({ action = null, limit = 30, offset = 0 } = {}) {
    const safeLimit = Math.min(Math.max(Number(limit) || 30, 1), 100);
    const safeOffset = Math.max(Number(offset) || 0, 0);

    const { rows } = await pool.query(
        `
        SELECT
            al.*,
            u.email AS actor_email,
            u.first_name AS actor_first_name,
            u.last_name AS actor_last_name
        FROM audit_logs al
        LEFT JOIN users u ON u.id = al.actor_user_id
        WHERE ($1::text IS NULL OR al.action ILIKE $1)
        ORDER BY al.created_at DESC
        LIMIT $2 OFFSET $3
        `,
        [action ? `%${action}%` : null, safeLimit, safeOffset]
    );

    return {
        logs: rows.map((r) => ({
            id: r.id,
            actorUserId: r.actor_user_id,
            actorEmail: r.actor_email || null,
            actorName: r.actor_first_name ? `${r.actor_first_name} ${r.actor_last_name}` : null,
            actorRole: r.actor_role,
            action: r.action,
            targetType: r.target_type,
            targetId: r.target_id,
            ipAddress: r.ip_address,
            metadata: r.metadata,
            createdAt: r.created_at,
        })),
        pagination: {
            limit: safeLimit,
            offset: safeOffset,
            count: rows.length,
        },
    };
}
