BEGIN;

-- Ensure a split rule can only reference a destination
-- owned by the same user.
ALTER TABLE wallets
ADD CONSTRAINT wallets_id_user_id_unique
UNIQUE (id, user_id);

ALTER TABLE beneficiaries
ADD CONSTRAINT beneficiaries_id_user_id_unique
UNIQUE (id, user_id);


CREATE TABLE split_rules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    user_id UUID NOT NULL REFERENCES users(id),

    wallet_id UUID,
    beneficiary_id UUID,

    rule_type VARCHAR(20) NOT NULL,

    fixed_amount_kobo BIGINT,
    percentage NUMERIC(5,2),

    priority INTEGER NOT NULL DEFAULT 1,

    status VARCHAR(20) NOT NULL DEFAULT 'active',

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    -- Exactly one destination must be selected.
    CONSTRAINT split_rules_destination_check
        CHECK (
            (wallet_id IS NOT NULL AND beneficiary_id IS NULL)
            OR
            (wallet_id IS NULL AND beneficiary_id IS NOT NULL)
        ),

    CONSTRAINT split_rules_value_check
        CHECK (
            (
                rule_type = 'fixed'
                AND fixed_amount_kobo IS NOT NULL
                AND fixed_amount_kobo > 0
                AND percentage IS NULL
            )
            OR
            (
                rule_type = 'percentage'
                AND percentage IS NOT NULL
                AND percentage > 0
                AND percentage <= 100
                AND fixed_amount_kobo IS NULL
            )
        ),

    CONSTRAINT split_rules_type_check
        CHECK (rule_type IN ('fixed', 'percentage')),

    CONSTRAINT split_rules_priority_check
        CHECK (priority > 0),

    CONSTRAINT split_rules_status_check
        CHECK (status IN ('active', 'paused')),

    CONSTRAINT split_rules_wallet_owner_fkey
        FOREIGN KEY (wallet_id, user_id)
        REFERENCES wallets(id, user_id),

    CONSTRAINT split_rules_beneficiary_owner_fkey
        FOREIGN KEY (beneficiary_id, user_id)
        REFERENCES beneficiaries(id, user_id)
);

-- A wallet can have at most one split rule.
CREATE UNIQUE INDEX split_rules_wallet_unique
ON split_rules(wallet_id)
WHERE wallet_id IS NOT NULL;

-- A beneficiary can have at most one split rule.
CREATE UNIQUE INDEX split_rules_beneficiary_unique
ON split_rules(beneficiary_id)
WHERE beneficiary_id IS NOT NULL;

COMMIT;
