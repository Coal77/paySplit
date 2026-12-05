-- Double-entry accounting ledger (FR-27).
-- Every financial movement creates one ledger_transactions row and two or more
-- append-only ledger_entries rows whose debits equal credits in kobo.

CREATE TABLE ledger_accounts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id),
    account_type VARCHAR(30) NOT NULL,
    salary_account_id UUID REFERENCES salary_accounts(id),
    wallet_id UUID REFERENCES wallets(id),
    currency VARCHAR(3) NOT NULL DEFAULT 'NGN',
    normal_balance VARCHAR(10) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT ledger_accounts_type_check
        CHECK (account_type IN (
            'salary_collection',
            'wallet',
            'external_inflow',
            'external_payout',
            'payout_clearing',
            'platform_fee'
        )),
    CONSTRAINT ledger_accounts_normal_balance_check
        CHECK (normal_balance IN ('debit', 'credit')),
    CONSTRAINT ledger_accounts_ownership_check
        CHECK (
            (
                account_type = 'salary_collection'
                AND user_id IS NOT NULL
                AND salary_account_id IS NOT NULL
                AND wallet_id IS NULL
            )
            OR (
                account_type = 'wallet'
                AND user_id IS NOT NULL
                AND wallet_id IS NOT NULL
                AND salary_account_id IS NULL
            )
            OR (
                account_type IN ('external_inflow', 'external_payout', 'payout_clearing', 'platform_fee')
                AND user_id IS NULL
                AND salary_account_id IS NULL
                AND wallet_id IS NULL
            )
        )
);

CREATE UNIQUE INDEX ledger_accounts_salary_unique
ON ledger_accounts(salary_account_id)
WHERE salary_account_id IS NOT NULL;

CREATE UNIQUE INDEX ledger_accounts_wallet_unique
ON ledger_accounts(wallet_id)
WHERE wallet_id IS NOT NULL;

CREATE UNIQUE INDEX ledger_accounts_system_type_currency_unique
ON ledger_accounts(account_type, currency)
WHERE user_id IS NULL;

CREATE INDEX idx_ledger_accounts_user_id
ON ledger_accounts(user_id)
WHERE user_id IS NOT NULL;

CREATE TABLE ledger_transactions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    reference VARCHAR(80) NOT NULL UNIQUE,
    user_id UUID NOT NULL REFERENCES users(id),
    tx_type VARCHAR(30) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'pending',
    amount_kobo BIGINT NOT NULL,
    currency VARCHAR(3) NOT NULL DEFAULT 'NGN',
    description TEXT NOT NULL,
    idempotency_key VARCHAR(150) NOT NULL UNIQUE,
    related_transaction_id UUID REFERENCES ledger_transactions(id),
    provider VARCHAR(50),
    provider_reference VARCHAR(150),
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT ledger_transactions_type_check
        CHECK (tx_type IN (
            'salary_inflow',
            'wallet_allocation',
            'beneficiary_transfer',
            'wallet_to_salary',
            'reversal',
            'fee'
        )),
    CONSTRAINT ledger_transactions_status_check
        CHECK (status IN ('pending', 'completed', 'failed', 'reversed')),
    CONSTRAINT ledger_transactions_amount_check
        CHECK (amount_kobo > 0)
);

CREATE INDEX idx_ledger_transactions_user_created
ON ledger_transactions(user_id, created_at DESC);

CREATE INDEX idx_ledger_transactions_user_type_status
ON ledger_transactions(user_id, tx_type, status);

CREATE INDEX idx_ledger_transactions_provider_ref
ON ledger_transactions(provider, provider_reference)
WHERE provider IS NOT NULL AND provider_reference IS NOT NULL;

CREATE TABLE ledger_entries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    transaction_id UUID NOT NULL REFERENCES ledger_transactions(id),
    ledger_account_id UUID NOT NULL REFERENCES ledger_accounts(id),
    direction VARCHAR(10) NOT NULL,
    amount_kobo BIGINT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT ledger_entries_direction_check
        CHECK (direction IN ('debit', 'credit')),
    CONSTRAINT ledger_entries_amount_check
        CHECK (amount_kobo > 0)
);

CREATE INDEX idx_ledger_entries_account_created
ON ledger_entries(ledger_account_id, created_at);

CREATE INDEX idx_ledger_entries_transaction
ON ledger_entries(transaction_id);

-- Seed system clearing and external boundary accounts for NGN.
INSERT INTO ledger_accounts (account_type, currency, normal_balance)
VALUES
    ('external_inflow', 'NGN', 'debit'),
    ('payout_clearing', 'NGN', 'credit'),
    ('external_payout', 'NGN', 'credit'),
    ('platform_fee', 'NGN', 'credit')
ON CONFLICT DO NOTHING;
