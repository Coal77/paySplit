CREATE TABLE salary_accounts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    user_id UUID NOT NULL UNIQUE REFERENCES users(id),

    account_number VARCHAR(20) NOT NULL,
    account_name VARCHAR(150) NOT NULL,
    bank_name VARCHAR(100) NOT NULL,
    bank_code VARCHAR(20),

    provider VARCHAR(50) NOT NULL,
    provider_account_reference VARCHAR(150) NOT NULL,

    status VARCHAR(20) NOT NULL DEFAULT 'pending',

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT salary_accounts_account_number_unique
        UNIQUE (account_number),

    CONSTRAINT salary_accounts_provider_reference_unique
        UNIQUE (provider, provider_account_reference),

    CONSTRAINT salary_accounts_status_check
        CHECK (status IN ('pending', 'active', 'suspended', 'failed'))
);
