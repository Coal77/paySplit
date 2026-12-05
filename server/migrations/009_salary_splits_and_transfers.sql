-- Incoming salary payments, automatic/manual split executions,
-- immutable per-rule execution snapshots, and idempotent external transfers.

CREATE TABLE salary_payments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id),
    salary_account_id UUID NOT NULL REFERENCES salary_accounts(id),
    ledger_transaction_id UUID REFERENCES ledger_transactions(id),
    amount_kobo BIGINT NOT NULL,
    currency VARCHAR(3) NOT NULL DEFAULT 'NGN',
    provider VARCHAR(50) NOT NULL,
    provider_reference VARCHAR(150) NOT NULL,
    source VARCHAR(30) NOT NULL DEFAULT 'provider_webhook',
    initiated_by_admin_id UUID REFERENCES users(id),
    status VARCHAR(20) NOT NULL DEFAULT 'pending',
    received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT salary_payments_amount_check
        CHECK (amount_kobo > 0),
    CONSTRAINT salary_payments_source_check
        CHECK (source IN ('provider_webhook', 'admin_test')),
    CONSTRAINT salary_payments_status_check
        CHECK (status IN ('pending', 'confirmed', 'failed')),
    CONSTRAINT salary_payments_provider_ref_unique
        UNIQUE (provider, provider_reference)
);

CREATE INDEX idx_salary_payments_user_received
ON salary_payments(user_id, received_at DESC);

CREATE TABLE split_executions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id),
    salary_payment_id UUID REFERENCES salary_payments(id),
    trigger_type VARCHAR(20) NOT NULL,
    base_amount_kobo BIGINT NOT NULL,
    allocated_wallets_kobo BIGINT NOT NULL DEFAULT 0,
    allocated_beneficiaries_kobo BIGINT NOT NULL DEFAULT 0,
    remaining_kobo BIGINT NOT NULL DEFAULT 0,
    status VARCHAR(30) NOT NULL DEFAULT 'pending',
    idempotency_key VARCHAR(150) NOT NULL UNIQUE,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT split_executions_trigger_check
        CHECK (trigger_type IN ('automatic', 'manual')),
    CONSTRAINT split_executions_base_amount_check
        CHECK (base_amount_kobo > 0),
    CONSTRAINT split_executions_totals_check
        CHECK (
            allocated_wallets_kobo >= 0
            AND allocated_beneficiaries_kobo >= 0
            AND remaining_kobo >= 0
        ),
    CONSTRAINT split_executions_status_check
        CHECK (status IN (
            'pending',
            'processing',
            'successful',
            'partially_completed',
            'failed'
        ))
);

-- Guarantee a single salary payment can never trigger duplicate automatic splits.
CREATE UNIQUE INDEX split_executions_auto_salary_unique
ON split_executions(salary_payment_id)
WHERE trigger_type = 'automatic' AND salary_payment_id IS NOT NULL;

CREATE INDEX idx_split_executions_user_created
ON split_executions(user_id, created_at DESC);

CREATE TABLE split_execution_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    split_execution_id UUID NOT NULL REFERENCES split_executions(id),
    split_rule_id UUID REFERENCES split_rules(id) ON DELETE SET NULL,
    rule_name_snapshot VARCHAR(120) NOT NULL,
    destination_type VARCHAR(20) NOT NULL,
    wallet_id UUID REFERENCES wallets(id),
    beneficiary_id UUID REFERENCES beneficiaries(id),
    destination_label_snapshot VARCHAR(150) NOT NULL,
    rule_type_snapshot VARCHAR(20) NOT NULL,
    percentage_snapshot NUMERIC(5,2),
    priority_snapshot INTEGER NOT NULL,
    requested_amount_kobo BIGINT NOT NULL,
    available_before_kobo BIGINT NOT NULL,
    actual_amount_kobo BIGINT NOT NULL DEFAULT 0,
    status VARCHAR(35) NOT NULL DEFAULT 'pending',
    skip_or_failure_reason TEXT,
    ledger_transaction_id UUID REFERENCES ledger_transactions(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT split_execution_items_dest_type_check
        CHECK (destination_type IN ('wallet', 'beneficiary')),
    CONSTRAINT split_execution_items_dest_match_check
        CHECK (
            (destination_type = 'wallet' AND wallet_id IS NOT NULL AND beneficiary_id IS NULL)
            OR (destination_type = 'beneficiary' AND beneficiary_id IS NOT NULL AND wallet_id IS NULL)
        ),
    CONSTRAINT split_execution_items_rule_type_check
        CHECK (rule_type_snapshot IN ('fixed', 'percentage')),
    CONSTRAINT split_execution_items_priority_check
        CHECK (priority_snapshot BETWEEN 1 AND 10),
    CONSTRAINT split_execution_items_amounts_check
        CHECK (
            requested_amount_kobo > 0
            AND available_before_kobo >= 0
            AND actual_amount_kobo >= 0
        ),
    CONSTRAINT split_execution_items_status_check
        CHECK (status IN (
            'pending',
            'successful',
            'skipped_insufficient_funds',
            'failed'
        ))
);

CREATE INDEX idx_split_execution_items_execution_order
ON split_execution_items(split_execution_id, priority_snapshot ASC, created_at ASC);

CREATE TABLE transfers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id),
    beneficiary_id UUID NOT NULL REFERENCES beneficiaries(id),
    split_execution_item_id UUID REFERENCES split_execution_items(id),
    ledger_transaction_id UUID NOT NULL REFERENCES ledger_transactions(id),
    amount_kobo BIGINT NOT NULL,
    fee_kobo BIGINT NOT NULL DEFAULT 0,
    currency VARCHAR(3) NOT NULL DEFAULT 'NGN',
    idempotency_key VARCHAR(150) NOT NULL UNIQUE,
    provider VARCHAR(50) NOT NULL,
    provider_transfer_code VARCHAR(150),
    provider_reference VARCHAR(150),
    status VARCHAR(20) NOT NULL DEFAULT 'pending',
    retry_count INTEGER NOT NULL DEFAULT 0,
    failure_reason TEXT,
    last_reconciled_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT transfers_amount_check
        CHECK (amount_kobo > 0 AND fee_kobo >= 0),
    CONSTRAINT transfers_status_check
        CHECK (status IN (
            'pending',
            'processing',
            'successful',
            'failed',
            'reversed',
            'uncertain'
        )),
    CONSTRAINT transfers_retry_count_check
        CHECK (retry_count >= 0)
);

CREATE UNIQUE INDEX transfers_provider_ref_unique
ON transfers(provider, provider_reference)
WHERE provider_reference IS NOT NULL;

CREATE INDEX idx_transfers_user_created
ON transfers(user_id, created_at DESC);

CREATE INDEX idx_transfers_open_reconciliation
ON transfers(status, updated_at)
WHERE status IN ('pending', 'processing', 'uncertain');
