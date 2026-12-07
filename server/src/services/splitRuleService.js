import pool from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import { maskAccountNumber } from './emailService.js';
import { recordAuditLog } from './auditService.js';

function serializeSplitRule(row, { canExecute = false } = {}) {
    const destinationType = row.wallet_id ? 'wallet' : 'beneficiary';
    const destination =
        destinationType === 'wallet'
            ? {
                  id: row.wallet_id,
                  type: 'wallet',
                  name: row.wallet_name,
                  category: row.wallet_category,
                  status: row.wallet_status,
                  targetAmountKobo:
                      row.wallet_target_amount_kobo !== null &&
                      row.wallet_target_amount_kobo !== undefined
                          ? Number(row.wallet_target_amount_kobo)
                          : null,
              }
            : {
                  id: row.beneficiary_id,
                  type: 'beneficiary',
                  name: row.beneficiary_name,
                  category: row.beneficiary_category,
                  bankName: row.beneficiary_bank_name,
                  accountName: row.beneficiary_account_name,
                  maskedAccountNumber: maskAccountNumber(row.beneficiary_account_number),
                  status: row.beneficiary_status,
              };

    const isOperational =
        row.status === 'active' &&
        canExecute &&
        destination.status === 'active';

    return {
        id: row.id,
        name: row.name,
        destinationType,
        destinationId: destination.id,
        destination,
        ruleType: row.rule_type,
        fixedAmountKobo:
            row.fixed_amount_kobo !== null && row.fixed_amount_kobo !== undefined
                ? Number(row.fixed_amount_kobo)
                : null,
        percentage:
            row.percentage !== null && row.percentage !== undefined
                ? Number(row.percentage)
                : null,
        priority: row.priority,
        status: row.status,
        isOperational,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

const SPLIT_RULE_SELECT = `
    SELECT
        sr.id,
        sr.user_id,
        sr.name,
        sr.wallet_id,
        sr.beneficiary_id,
        sr.rule_type,
        sr.fixed_amount_kobo,
        sr.percentage,
        sr.priority,
        sr.status,
        sr.created_at,
        sr.updated_at,
        w.name AS wallet_name,
        w.category AS wallet_category,
        w.status AS wallet_status,
        w.target_amount_kobo AS wallet_target_amount_kobo,
        b.name AS beneficiary_name,
        b.category AS beneficiary_category,
        b.bank_name AS beneficiary_bank_name,
        b.account_name AS beneficiary_account_name,
        b.account_number AS beneficiary_account_number,
        b.status AS beneficiary_status
    FROM split_rules sr
    LEFT JOIN wallets w ON w.id = sr.wallet_id
    LEFT JOIN beneficiaries b ON b.id = sr.beneficiary_id
`;

async function userCanExecuteRules(executor, user) {
    if (!user?.emailVerified || user?.kycStatus !== 'approved') {
        return false;
    }

    const { rows } = await executor.query(
        `
        SELECT id
        FROM salary_accounts
        WHERE user_id = $1 AND status = 'active'
        LIMIT 1
        `,
        [user.id]
    );
    return rows.length > 0;
}

export async function listSplitRules(user, { status = 'all' } = {}) {
    const normalizedFilter = String(status || 'all').trim().toLowerCase();
    const validFilters = new Set(['all', 'active', 'paused', 'draft']);
    if (!validFilters.has(normalizedFilter)) {
        throw new AppError(
            400,
            'INVALID_STATUS_FILTER',
            'Status filter must be one of: all, active, paused, draft.'
        );
    }

    const [canExecute, rulesRes] = await Promise.all([
        userCanExecuteRules(pool, user),
        pool.query(
            `
            ${SPLIT_RULE_SELECT}
            WHERE sr.user_id = $1
                AND sr.status <> 'deleted'
                AND ($2 = 'all' OR sr.status = $2)
            ORDER BY sr.priority ASC, sr.created_at ASC
            `,
            [user.id, normalizedFilter]
        ),
    ]);

    const rules = rulesRes.rows.map((row) => serializeSplitRule(row, { canExecute }));

    let totalActivePercentage = 0;
    let totalActiveFixedKobo = 0;
    for (const rule of rules) {
        if (rule.status === 'active') {
            if (rule.ruleType === 'percentage' && rule.percentage) {
                totalActivePercentage += rule.percentage;
            } else if (rule.ruleType === 'fixed' && rule.fixedAmountKobo) {
                totalActiveFixedKobo += rule.fixedAmountKobo;
            }
        }
    }

    return {
        rules,
        summary: {
            totalCount: rules.length,
            activeCount: rules.filter((r) => r.status === 'active').length,
            pausedCount: rules.filter((r) => r.status === 'paused').length,
            draftCount: rules.filter((r) => r.status === 'draft').length,
            totalActivePercentage: Math.round(totalActivePercentage * 100) / 100,
            totalActiveFixedKobo,
            canExecuteRules: canExecute,
        },
    };
}

export async function getSplitRuleDetail(user, ruleId) {
    const [canExecute, ruleRes, historyRes] = await Promise.all([
        userCanExecuteRules(pool, user),
        pool.query(
            `
            ${SPLIT_RULE_SELECT}
            WHERE sr.id = $1
                AND sr.user_id = $2
                AND sr.status <> 'deleted'
            LIMIT 1
            `,
            [ruleId, user.id]
        ),
        pool.query(
            `
            SELECT
                sei.id,
                sei.split_execution_id,
                sei.requested_amount_kobo,
                sei.available_before_kobo,
                sei.actual_amount_kobo,
                sei.priority_snapshot,
                sei.status,
                sei.skip_or_failure_reason,
                sei.created_at,
                se.trigger_type,
                se.base_amount_kobo,
                se.status AS execution_status
            FROM split_execution_items sei
            INNER JOIN split_executions se ON se.id = sei.split_execution_id
            WHERE sei.split_rule_id = $1
                AND se.user_id = $2
            ORDER BY sei.created_at DESC
            LIMIT 20
            `,
            [ruleId, user.id]
        ),
    ]);

    const row = ruleRes.rows[0];
    if (!row) {
        throw new AppError(404, 'SPLIT_RULE_NOT_FOUND', 'Split rule not found.');
    }

    return {
        ...serializeSplitRule(row, { canExecute }),
        executionHistory: historyRes.rows.map((item) => ({
            id: item.id,
            splitExecutionId: item.split_execution_id,
            triggerType: item.trigger_type,
            baseAmountKobo: Number(item.base_amount_kobo),
            requestedAmountKobo: Number(item.requested_amount_kobo),
            availableBeforeKobo: Number(item.available_before_kobo),
            actualAmountKobo: Number(item.actual_amount_kobo),
            priority: item.priority_snapshot,
            status: item.status,
            executionStatus: item.execution_status,
            skipOrFailureReason: item.skip_or_failure_reason,
            createdAt: item.created_at,
        })),
    };
}

export async function createSplitRule({ user, data, ipAddress = null }) {
    const desiredStatus = data.status || (user.kycStatus === 'approved' ? 'active' : 'draft');

    if (desiredStatus === 'active' && user.kycStatus !== 'approved') {
        throw new AppError(
            403,
            'KYC_REQUIRED',
            'Complete identity verification (KYC) before activating a split rule. You can save it as a draft in the meantime.',
            {
                kycStatus: user.kycStatus,
                allowedStatus: 'draft',
            }
        );
    }

    const client = await pool.connect();
    let createdRuleId;
    try {
        await client.query('BEGIN');

        if (data.destinationType === 'wallet') {
            const { rows: walletRows } = await client.query(
                `
                SELECT id, name, status
                FROM wallets
                WHERE id = $1 AND user_id = $2 AND status = 'active'
                LIMIT 1
                `,
                [data.destinationId, user.id]
            );
            if (!walletRows[0]) {
                throw new AppError(404, 'WALLET_NOT_FOUND', 'Selected wallet was not found or is archived.');
            }

            const { rows: existingRuleRows } = await client.query(
                `
                SELECT id, name, status
                FROM split_rules
                WHERE wallet_id = $1 AND status <> 'deleted'
                LIMIT 1
                `,
                [data.destinationId]
            );
            if (existingRuleRows[0]) {
                throw new AppError(
                    409,
                    'SPLIT_RULE_DESTINATION_EXISTS',
                    'This wallet already has a split rule. Edit or reconfigure the existing rule instead.',
                    {
                        existingRuleId: existingRuleRows[0].id,
                        existingRuleName: existingRuleRows[0].name,
                        existingRuleStatus: existingRuleRows[0].status,
                    }
                );
            }
        } else {
            const { rows: benRows } = await client.query(
                `
                SELECT id, name, status
                FROM beneficiaries
                WHERE id = $1 AND user_id = $2 AND status = 'active'
                LIMIT 1
                `,
                [data.destinationId, user.id]
            );
            if (!benRows[0]) {
                throw new AppError(
                    404,
                    'BENEFICIARY_NOT_FOUND',
                    'Selected beneficiary was not found or is archived.'
                );
            }

            const { rows: existingRuleRows } = await client.query(
                `
                SELECT id, name, status
                FROM split_rules
                WHERE beneficiary_id = $1 AND status <> 'deleted'
                LIMIT 1
                `,
                [data.destinationId]
            );
            if (existingRuleRows[0]) {
                throw new AppError(
                    409,
                    'SPLIT_RULE_DESTINATION_EXISTS',
                    'This beneficiary already has a split rule. Edit or reconfigure the existing rule instead.',
                    {
                        existingRuleId: existingRuleRows[0].id,
                        existingRuleName: existingRuleRows[0].name,
                        existingRuleStatus: existingRuleRows[0].status,
                    }
                );
            }
        }

        const { rows: insertRows } = await client.query(
            `
            INSERT INTO split_rules (
                user_id,
                name,
                wallet_id,
                beneficiary_id,
                rule_type,
                fixed_amount_kobo,
                percentage,
                priority,
                status
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
            RETURNING id
            `,
            [
                user.id,
                data.name,
                data.destinationType === 'wallet' ? data.destinationId : null,
                data.destinationType === 'beneficiary' ? data.destinationId : null,
                data.ruleType,
                data.ruleType === 'fixed' ? data.fixedAmountKobo : null,
                data.ruleType === 'percentage' ? data.percentage : null,
                data.priority,
                desiredStatus,
            ]
        );
        createdRuleId = insertRows[0].id;

        await recordAuditLog(client, {
            actorUserId: user.id,
            actorRole: user.role,
            action: 'split_rule.created',
            targetType: 'split_rule',
            targetId: createdRuleId,
            ipAddress,
            metadata: {
                name: data.name,
                destinationType: data.destinationType,
                destinationId: data.destinationId,
                ruleType: data.ruleType,
                fixedAmountKobo: data.ruleType === 'fixed' ? data.fixedAmountKobo : null,
                percentage: data.ruleType === 'percentage' ? data.percentage : null,
                priority: data.priority,
                status: desiredStatus,
            },
        });

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }

    return getSplitRuleDetail(user, createdRuleId);
}

export async function updateSplitRule({ user, ruleId, updates, ipAddress = null }) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const { rows } = await client.query(
            `
            SELECT
                id,
                name,
                rule_type,
                fixed_amount_kobo,
                percentage,
                priority,
                status
            FROM split_rules
            WHERE id = $1 AND user_id = $2 AND status <> 'deleted'
            FOR UPDATE
            `,
            [ruleId, user.id]
        );

        const existing = rows[0];
        if (!existing) {
            throw new AppError(404, 'SPLIT_RULE_NOT_FOUND', 'Split rule not found.');
        }

        const nextStatus = updates.status ?? existing.status;
        if (nextStatus === 'active' && user.kycStatus !== 'approved') {
            throw new AppError(
                403,
                'KYC_REQUIRED',
                'Complete identity verification (KYC) before activating a split rule.',
                { kycStatus: user.kycStatus }
            );
        }

        const nextRuleType = updates.ruleType ?? existing.rule_type;
        let nextFixedAmountKobo =
            updates.fixedAmountKobo !== undefined
                ? updates.fixedAmountKobo
                : existing.fixed_amount_kobo !== null
                  ? Number(existing.fixed_amount_kobo)
                  : null;
        let nextPercentage =
            updates.percentage !== undefined
                ? updates.percentage
                : existing.percentage !== null
                  ? Number(existing.percentage)
                  : null;

        if (nextRuleType === 'fixed') {
            nextPercentage = null;
            if (!nextFixedAmountKobo || nextFixedAmountKobo <= 0) {
                throw new AppError(
                    400,
                    'VALIDATION_ERROR',
                    'A positive fixed amount in kobo is required when rule type is "fixed".'
                );
            }
        } else {
            nextFixedAmountKobo = null;
            if (!nextPercentage || nextPercentage <= 0 || nextPercentage > 100) {
                throw new AppError(
                    400,
                    'VALIDATION_ERROR',
                    'A percentage between 0.01 and 100 is required when rule type is "percentage".'
                );
            }
        }

        const nextName = updates.name ?? existing.name;
        const nextPriority = updates.priority ?? existing.priority;

        await client.query(
            `
            UPDATE split_rules
            SET
                name = $1,
                rule_type = $2,
                fixed_amount_kobo = $3,
                percentage = $4,
                priority = $5,
                status = $6,
                updated_at = NOW()
            WHERE id = $7
            `,
            [
                nextName,
                nextRuleType,
                nextFixedAmountKobo,
                nextPercentage,
                nextPriority,
                nextStatus,
                ruleId,
            ]
        );

        await recordAuditLog(client, {
            actorUserId: user.id,
            actorRole: user.role,
            action: 'split_rule.updated',
            targetType: 'split_rule',
            targetId: ruleId,
            ipAddress,
            metadata: {
                name: nextName,
                ruleType: nextRuleType,
                fixedAmountKobo: nextFixedAmountKobo,
                percentage: nextPercentage,
                priority: nextPriority,
                previousStatus: existing.status,
                status: nextStatus,
            },
        });

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }

    return getSplitRuleDetail(user, ruleId);
}

export async function transitionSplitRuleStatus({ user, ruleId, targetStatus, ipAddress = null }) {
    if (targetStatus === 'active' && user.kycStatus !== 'approved') {
        throw new AppError(
            403,
            'KYC_REQUIRED',
            'Complete identity verification (KYC) before activating or resuming a split rule.',
            { kycStatus: user.kycStatus }
        );
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const { rows } = await client.query(
            `
            SELECT id, status
            FROM split_rules
            WHERE id = $1 AND user_id = $2 AND status <> 'deleted'
            FOR UPDATE
            `,
            [ruleId, user.id]
        );

        const existing = rows[0];
        if (!existing) {
            throw new AppError(404, 'SPLIT_RULE_NOT_FOUND', 'Split rule not found.');
        }

        if (targetStatus === 'paused' && existing.status !== 'active') {
            throw new AppError(
                400,
                'INVALID_RULE_TRANSITION',
                'Only active split rules can be paused.'
            );
        }

        if (targetStatus === 'active' && existing.status === 'active') {
            await client.query('ROLLBACK');
            return getSplitRuleDetail(user, ruleId);
        }

        await client.query(
            `
            UPDATE split_rules
            SET status = $1, updated_at = NOW()
            WHERE id = $2
            `,
            [targetStatus, ruleId]
        );

        await recordAuditLog(client, {
            actorUserId: user.id,
            actorRole: user.role,
            action: targetStatus === 'paused' ? 'split_rule.paused' : 'split_rule.activated',
            targetType: 'split_rule',
            targetId: ruleId,
            ipAddress,
            metadata: {
                previousStatus: existing.status,
                status: targetStatus,
            },
        });

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }

    return getSplitRuleDetail(user, ruleId);
}

export async function deleteSplitRule({ user, ruleId, ipAddress = null }) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const { rows } = await client.query(
            `
            SELECT id, name, status
            FROM split_rules
            WHERE id = $1 AND user_id = $2 AND status <> 'deleted'
            FOR UPDATE
            `,
            [ruleId, user.id]
        );

        const existing = rows[0];
        if (!existing) {
            throw new AppError(404, 'SPLIT_RULE_NOT_FOUND', 'Split rule not found.');
        }

        await client.query(
            `
            UPDATE split_rules
            SET status = 'deleted', updated_at = NOW()
            WHERE id = $1
            `,
            [ruleId]
        );

        await recordAuditLog(client, {
            actorUserId: user.id,
            actorRole: user.role,
            action: 'split_rule.deleted',
            targetType: 'split_rule',
            targetId: ruleId,
            ipAddress,
            metadata: {
                name: existing.name,
                previousStatus: existing.status,
            },
        });

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}
