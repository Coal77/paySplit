
CREATE TABLE wallets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    user_id UUID NOT NULL REFERENCES users(id),

    name VARCHAR(100) NOT NULL,
    category VARCHAR(50) NOT NULL,

    target_amount_kobo BIGINT,

    status VARCHAR(20) NOT NULL DEFAULT 'active',

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT wallets_target_amount_check
        CHECK (target_amount_kobo IS NULL OR target_amount_kobo > 0),

    CONSTRAINT wallets_status_check
        CHECK (status IN ('active', 'archived'))
);
