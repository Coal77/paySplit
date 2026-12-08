import pool from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import { computeNextExpectedSalaryDate } from '../utils/dates.js';
import { getSalaryAccountForUser } from './salaryAccountService.js';
import { listWallets } from './walletService.js';
import { listSplitExecutions } from './splitExecutionService.js';
import { listTransactionsForUser } from './transactionService.js';

function resolvePeriodRange({ period = 'this_month', from = null, to = null } = {}) {
    const now = new Date();

    if (from || to) {
        const fromIso = from ? new Date(`${from}T00:00:00.000Z`) : null;
        const toIso = to ? new Date(`${to}T23:59:59.999Z`) : null;
        if ((fromIso && Number.isNaN(fromIso.getTime())) || (toIso && Number.isNaN(toIso.getTime()))) {
            throw new AppError(400, 'INVALID_PERIOD', 'Date parameters must use YYYY-MM-DD format.');
        }
        return {
            key: 'custom',
            label: `${from || 'Start'} to ${to || 'Present'}`,
            from: fromIso ? fromIso.toISOString() : null,
            to: toIso ? toIso.toISOString() : null,
        };
    }

    const key = String(period || 'this_month').trim().toLowerCase();
    if (key === 'this_month') {
        const startOfMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
        return {
            key,
            label: startOfMonth.toLocaleString('en-US', {
                month: 'long',
                year: 'numeric',
                timeZone: 'UTC',
            }),
            from: startOfMonth.toISOString(),
            to: null,
        };
    }
    if (key === 'last_30_days') {
        const d = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        return {
            key,
            label: 'Last 30 Days',
            from: d.toISOString(),
            to: null,
        };
    }
    if (key === 'last_90_days') {
        const d = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
        return {
            key,
            label: 'Last 90 Days',
            from: d.toISOString(),
            to: null,
        };
    }
    if (key === 'all_time') {
        return {
            key,
            label: 'All Time',
            from: null,
            to: null,
        };
    }

    throw new AppError(
        400,
        'INVALID_PERIOD',
        'Period must be one of: this_month, last_30_days, last_90_days, all_time.'
    );
}

function buildOnboardingPrompt(user, salaryAccount) {
    if (!user.profileCompleted) {
        return {
            code: 'COMPLETE_PROFILE',
            message: 'Complete your profile setup (country and phone number) to begin identity verification.',
        };
    }
    if (user.kycStatus !== 'approved') {
        if (user.kycStatus === 'pending_review') {
            return {
                code: 'KYC_PENDING_REVIEW',
                message: 'Your identity verification is currently under review.',
            };
        }
        return {
            code: 'COMPLETE_KYC',
            message: 'Complete identity verification (KYC) to unlock your salary collection account and automated splits.',
        };
    }
    if (!salaryAccount) {
        return {
            code: 'PROVISION_SALARY_ACCOUNT',
            message: 'Provision your dedicated salary collection account so your employer can pay your salary into PaySplit.',
        };
    }
    return null;
}

export async function getCustomerDashboard(user, { period = 'this_month', from = null, to = null } = {}) {
    const resolvedPeriod = resolvePeriodRange({ period, from, to });

    const [
        salaryAccountResult,
        wallets,
        recentSplitsResult,
        recentTxResult,
        periodAggResult,
        activeRulesCountResult,
        thisMonthSalaryCountResult,
    ] = await Promise.all([
        getSalaryAccountForUser(user),
        listWallets(user.id),
        listSplitExecutions(user.id, { limit: 5, offset: 0 }),
        listTransactionsForUser(user.id, { limit: 10, offset: 0 }),
        pool.query(
            `
            SELECT
                COALESCE(SUM(CASE WHEN tx_type = 'salary_inflow' AND status = 'completed' THEN amount_kobo ELSE 0 END), 0)::bigint AS salary_received_kobo,
                COALESCE(SUM(CASE WHEN tx_type = 'wallet_allocation' AND status = 'completed' THEN amount_kobo ELSE 0 END), 0)::bigint AS allocated_wallets_kobo,
                COALESCE(SUM(CASE WHEN tx_type = 'beneficiary_transfer' AND status = 'completed' THEN amount_kobo ELSE 0 END), 0)::bigint AS allocated_beneficiaries_kobo,
                COALESCE(SUM(CASE WHEN tx_type = 'wallet_to_salary' AND status = 'completed' THEN amount_kobo ELSE 0 END), 0)::bigint AS wallet_to_salary_kobo
            FROM ledger_transactions
            WHERE user_id = $1
                AND ($2::timestamptz IS NULL OR created_at >= $2::timestamptz)
                AND ($3::timestamptz IS NULL OR created_at <= $3::timestamptz)
            `,
            [user.id, resolvedPeriod.from, resolvedPeriod.to]
        ),
        pool.query(
            `
            SELECT COUNT(*)::int AS active_count
            FROM split_rules
            WHERE user_id = $1 AND status = 'active'
            `,
            [user.id]
        ),
        pool.query(
            `
            SELECT COUNT(*)::int AS count
            FROM salary_payments
            WHERE user_id = $1
                AND status = 'confirmed'
                AND received_at >= date_trunc('month', NOW())
            `,
            [user.id]
        ),
    ]);

    const salaryAccount = salaryAccountResult.salaryAccount;
    const agg = periodAggResult.rows[0] || {};
    const salaryReceivedKobo = Number(agg.salary_received_kobo || 0);
    const allocatedToWalletsKobo = Number(agg.allocated_wallets_kobo || 0);
    const allocatedToBeneficiariesKobo = Number(agg.allocated_beneficiaries_kobo || 0);
    const totalAllocatedKobo = allocatedToWalletsKobo + allocatedToBeneficiariesKobo;
    const totalWalletBalanceKobo = wallets.reduce(
        (sum, w) => sum + Number(w.availableBalanceKobo || 0),
        0
    );
    const remainingSalaryKobo = salaryAccount ? Number(salaryAccount.availableBalanceKobo || 0) : 0;
    const activeRuleCount = activeRulesCountResult.rows[0]?.active_count || 0;

    const nextExpectedSalaryDate = computeNextExpectedSalaryDate(user.expectedSalaryDay);
    const nowDay = new Date().getUTCDate();
    const salaryAwaited = Boolean(
        user.expectedSalaryDay &&
            nowDay >= user.expectedSalaryDay &&
            Number(thisMonthSalaryCountResult.rows[0]?.count || 0) === 0
    );

    const runNowAvailable = Boolean(
        user.emailVerified &&
            user.kycStatus === 'approved' &&
            salaryAccount &&
            salaryAccount.status === 'active' &&
            remainingSalaryKobo > 0 &&
            activeRuleCount > 0
    );

    return {
        onboarding: {
            emailVerified: user.emailVerified,
            profileCompleted: user.profileCompleted,
            kycStatus: user.kycStatus,
            salaryAccountProvisioned: Boolean(salaryAccount),
            canPerformFinancialActions: user.canPerformFinancialActions,
            prompt: buildOnboardingPrompt(user, salaryAccount),
        },
        period: resolvedPeriod,
        salaryAccount,
        expectedSchedule: {
            expectedSalaryDay: user.expectedSalaryDay,
            nextExpectedSalaryDate,
            nextExpectedSplitDate: nextExpectedSalaryDate,
            isEstimate: true,
            salaryAwaited,
            disclaimer:
                'Expected salary and split dates are user-configured estimates, not confirmed payments.',
        },
        summary: {
            salaryReceivedKobo,
            totalAllocatedKobo,
            allocatedToWalletsKobo,
            allocatedToBeneficiariesKobo,
            totalWalletBalanceKobo,
            remainingSalaryKobo,
        },
        runNow: {
            available: runNowAvailable,
            eligibleBalanceKobo: remainingSalaryKobo,
            activeRuleCount,
        },
        wallets,
        recentSplits: recentSplitsResult.executions,
        recentTransactions: recentTxResult.transactions,
    };
}
