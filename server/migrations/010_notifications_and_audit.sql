-- User notifications, notification preferences, and immutable audit logs.

CREATE TABLE notifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id),
    event_type VARCHAR(50) NOT NULL,
    event_key VARCHAR(150) NOT NULL,
    channel VARCHAR(20) NOT NULL,
    title VARCHAR(200) NOT NULL,
    message TEXT NOT NULL,
    is_read BOOLEAN NOT NULL DEFAULT FALSE,
    sent_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT notifications_channel_check
        CHECK (channel IN ('in_app', 'email')),
    CONSTRAINT notifications_dedup_unique
        UNIQUE (user_id, channel, event_key)
);

CREATE INDEX idx_notifications_user_unread
ON notifications(user_id, is_read, created_at DESC);

CREATE TABLE notification_preferences (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    email_salary_received BOOLEAN NOT NULL DEFAULT TRUE,
    email_disbursement_receipt BOOLEAN NOT NULL DEFAULT TRUE,
    email_failed_transfer BOOLEAN NOT NULL DEFAULT TRUE,
    email_monthly_summary BOOLEAN NOT NULL DEFAULT TRUE,
    in_app_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_user_id UUID REFERENCES users(id),
    actor_role VARCHAR(20) NOT NULL,
    action VARCHAR(100) NOT NULL,
    target_type VARCHAR(50),
    target_id VARCHAR(100),
    ip_address VARCHAR(64),
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT audit_logs_actor_role_check
        CHECK (actor_role IN ('user', 'admin', 'system'))
);

CREATE INDEX idx_audit_logs_actor_created
ON audit_logs(actor_user_id, created_at DESC);

CREATE INDEX idx_audit_logs_action_created
ON audit_logs(action, created_at DESC);
