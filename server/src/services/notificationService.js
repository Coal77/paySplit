import pool from '../config/db.js';
import { AppError } from '../utils/AppError.js';

const OPTIONAL_EMAIL_PREFERENCE_MAP = {
    salary_received: 'email_salary_received',
    disbursement_receipt: 'email_disbursement_receipt',
    failed_transfer: 'email_failed_transfer',
    monthly_split_summary: 'email_monthly_summary',
};

function serializePreferences(row) {
    return {
        emailSalaryReceived: row.email_salary_received,
        emailDisbursementReceipt: row.email_disbursement_receipt,
        emailFailedTransfer: row.email_failed_transfer,
        emailMonthlySummary: row.email_monthly_summary,
        inAppEnabled: row.in_app_enabled,
        updatedAt: row.updated_at,
    };
}

function serializeNotification(row) {
    return {
        id: row.id,
        eventType: row.event_type,
        eventKey: row.event_key,
        title: row.title,
        message: row.message,
        isRead: row.is_read,
        createdAt: row.created_at,
    };
}

export async function getNotificationPreferences(userId) {
    await pool.query(
        'INSERT INTO notification_preferences (user_id) VALUES ($1) ON CONFLICT DO NOTHING',
        [userId]
    );

    const { rows } = await pool.query(
        `
        SELECT
            email_salary_received,
            email_disbursement_receipt,
            email_failed_transfer,
            email_monthly_summary,
            in_app_enabled,
            updated_at
        FROM notification_preferences
        WHERE user_id = $1
        `,
        [userId]
    );

    return serializePreferences(rows[0]);
}

export async function updateNotificationPreferences(userId, updates) {
    const current = await getNotificationPreferences(userId);

    const next = {
        emailSalaryReceived: updates.emailSalaryReceived ?? current.emailSalaryReceived,
        emailDisbursementReceipt:
            updates.emailDisbursementReceipt ?? current.emailDisbursementReceipt,
        emailFailedTransfer: updates.emailFailedTransfer ?? current.emailFailedTransfer,
        emailMonthlySummary: updates.emailMonthlySummary ?? current.emailMonthlySummary,
        inAppEnabled: updates.inAppEnabled ?? current.inAppEnabled,
    };

    const { rows } = await pool.query(
        `
        UPDATE notification_preferences
        SET
            email_salary_received = $1,
            email_disbursement_receipt = $2,
            email_failed_transfer = $3,
            email_monthly_summary = $4,
            in_app_enabled = $5,
            updated_at = NOW()
        WHERE user_id = $6
        RETURNING
            email_salary_received,
            email_disbursement_receipt,
            email_failed_transfer,
            email_monthly_summary,
            in_app_enabled,
            updated_at
        `,
        [
            next.emailSalaryReceived,
            next.emailDisbursementReceipt,
            next.emailFailedTransfer,
            next.emailMonthlySummary,
            next.inAppEnabled,
            userId,
        ]
    );

    return serializePreferences(rows[0]);
}

export async function listInAppNotifications(userId, { limit = 30, unreadOnly = false } = {}) {
    const safeLimit = Math.min(Math.max(Number(limit) || 30, 1), 100);

    const { rows } = await pool.query(
        `
        SELECT id, event_type, event_key, title, message, is_read, created_at
        FROM notifications
        WHERE user_id = $1
            AND channel = 'in_app'
            AND ($2::boolean = FALSE OR is_read = FALSE)
        ORDER BY created_at DESC
        LIMIT $3
        `,
        [userId, unreadOnly, safeLimit]
    );

    const { rows: countRows } = await pool.query(
        `
        SELECT COUNT(*)::int AS unread_count
        FROM notifications
        WHERE user_id = $1
            AND channel = 'in_app'
            AND is_read = FALSE
        `,
        [userId]
    );

    return {
        notifications: rows.map(serializeNotification),
        unreadCount: countRows[0].unread_count,
    };
}

export async function markNotificationRead(userId, notificationId) {
    const { rows } = await pool.query(
        `
        UPDATE notifications
        SET is_read = TRUE
        WHERE id = $1
            AND user_id = $2
            AND channel = 'in_app'
        RETURNING id, event_type, event_key, title, message, is_read, created_at
        `,
        [notificationId, userId]
    );

    if (rows.length === 0) {
        throw new AppError(404, 'NOTIFICATION_NOT_FOUND', 'Notification not found.');
    }

    return serializeNotification(rows[0]);
}

export async function markAllNotificationsRead(userId) {
    const { rowCount } = await pool.query(
        `
        UPDATE notifications
        SET is_read = TRUE
        WHERE user_id = $1
            AND channel = 'in_app'
            AND is_read = FALSE
        `,
        [userId]
    );

    return { updatedCount: rowCount };
}

/**
 * Dispatches in-app and/or email notifications with database-enforced deduplication
 * on (user_id, channel, event_key) and optional-preference checks (PRD FR-24).
 */
export async function dispatchNotification({
    userId,
    eventType,
    eventKey,
    title,
    message,
    mandatory = false,
    sendEmailFn = null,
}) {
    await pool.query(
        'INSERT INTO notification_preferences (user_id) VALUES ($1) ON CONFLICT DO NOTHING',
        [userId]
    );

    const { rows: prefRows } = await pool.query(
        `
        SELECT
            email_salary_received,
            email_disbursement_receipt,
            email_failed_transfer,
            email_monthly_summary,
            in_app_enabled
        FROM notification_preferences
        WHERE user_id = $1
        `,
        [userId]
    );

    const prefs = prefRows[0];
    const result = { inAppCreated: false, emailSent: false, emailSkipped: false };

    if (mandatory || prefs?.in_app_enabled) {
        const { rows } = await pool.query(
            `
            INSERT INTO notifications (user_id, event_type, event_key, channel, title, message, sent_at)
            VALUES ($1, $2, $3, 'in_app', $4, $5, NOW())
            ON CONFLICT (user_id, channel, event_key) DO NOTHING
            RETURNING id
            `,
            [userId, eventType, eventKey, title, message]
        );
        result.inAppCreated = rows.length > 0;
    }

    if (sendEmailFn) {
        const prefColumn = OPTIONAL_EMAIL_PREFERENCE_MAP[eventType];
        const emailAllowed = mandatory || !prefColumn || Boolean(prefs?.[prefColumn]);

        if (!emailAllowed) {
            result.emailSkipped = true;
            return result;
        }

        const { rows } = await pool.query(
            `
            INSERT INTO notifications (user_id, event_type, event_key, channel, title, message)
            VALUES ($1, $2, $3, 'email', $4, $5)
            ON CONFLICT (user_id, channel, event_key) DO NOTHING
            RETURNING id
            `,
            [userId, eventType, eventKey, title, message]
        );

        if (rows.length === 0) {
            // Already sent or queued for this exact eventKey.
            result.emailSkipped = true;
            return result;
        }

        const emailRowId = rows[0].id;
        try {
            await sendEmailFn();
            await pool.query('UPDATE notifications SET sent_at = NOW() WHERE id = $1', [emailRowId]);
            result.emailSent = true;
        } catch (err) {
            if (process.env.NODE_ENV !== 'test') {
                console.error(`Failed to send "${eventType}" email for user ${userId}:`, err.message);
            }
        }
    }

    return result;
}
