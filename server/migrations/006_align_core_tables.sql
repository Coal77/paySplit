-- Align core tables (users, wallets, beneficiaries, salary_accounts, split_rules)
-- with PRD v1.2 requirements while keeping earlier migrations append-only.

-- 1. users
ALTER TABLE users
    ADD COLUMN first_name VARCHAR(100),
    ADD COLUMN last_name VARCHAR(100),
    ADD COLUMN country VARCHAR(2),
    ADD COLUMN phone_number VARCHAR(30),
    ADD COLUMN role VARCHAR(20) NOT NULL DEFAULT 'user',
    ADD COLUMN expected_salary_day SMALLINT,
    ADD COLUMN is_active BOOLEAN NOT NULL DEFAULT TRUE;

UPDATE users
SET
    first_name = split_part(trim(full_name), ' ', 1),
    last_name = COALESCE(NULLIF(trim(substring(trim(full_name) FROM position(' ' IN trim(full_name)))), ''), split_part(trim(full_name), ' ', 1))
WHERE first_name IS NULL;

ALTER TABLE users
    ALTER COLUMN first_name SET NOT NULL,
    ALTER COLUMN last_name SET NOT NULL,
    DROP COLUMN full_name;

ALTER TABLE users
    DROP CONSTRAINT users_kyc_status_check;

ALTER TABLE users
    ALTER COLUMN kyc_status TYPE VARCHAR(30);

UPDATE users
SET kyc_status = 'not_started'
WHERE kyc_status = 'pending';

ALTER TABLE users
    ALTER COLUMN kyc_status SET DEFAULT 'not_started',
    ADD CONSTRAINT users_kyc_status_check
        CHECK (kyc_status IN (
            'not_started',
            'in_progress',
            'pending_review',
            'action_required',
            'approved',
            'rejected',
            'reverification_required'
        )),
    ADD CONSTRAINT users_role_check
        CHECK (role IN ('user', 'admin')),
    ADD CONSTRAINT users_expected_salary_day_check
        CHECK (expected_salary_day IS NULL OR expected_salary_day BETWEEN 1 AND 31);

-- 2. wallets
ALTER TABLE wallets
    ADD COLUMN description TEXT,
    ADD COLUMN accent_color VARCHAR(30);

CREATE INDEX idx_wallets_user_id ON wallets(user_id);

-- 3. beneficiaries
ALTER TABLE beneficiaries
    ADD COLUMN name VARCHAR(150),
    ADD COLUMN narration VARCHAR(255),
    ADD COLUMN provider VARCHAR(50),
    ADD COLUMN provider_recipient_code VARCHAR(150),
    ADD COLUMN status VARCHAR(20) NOT NULL DEFAULT 'active';

UPDATE beneficiaries
SET name = account_name
WHERE name IS NULL;

ALTER TABLE beneficiaries
    ALTER COLUMN name SET NOT NULL,
    ADD CONSTRAINT beneficiaries_status_check
        CHECK (status IN ('active', 'archived')),
    DROP CONSTRAINT beneficiaries_user_account_unique;

-- Allow re-adding an account number that was previously archived.
CREATE UNIQUE INDEX beneficiaries_active_user_account_unique
ON beneficiaries(user_id, account_number, bank_code)
WHERE status = 'active';

CREATE INDEX idx_beneficiaries_user_id ON beneficiaries(user_id);

-- 4. salary_accounts
ALTER TABLE salary_accounts
    ADD COLUMN provider_customer_code VARCHAR(150),
    ADD COLUMN currency VARCHAR(3) NOT NULL DEFAULT 'NGN';

-- 5. split_rules
ALTER TABLE split_rules
    ADD COLUMN name VARCHAR(120);

UPDATE split_rules
SET name = 'Split Rule'
WHERE name IS NULL;

ALTER TABLE split_rules
    ALTER COLUMN name SET NOT NULL,
    DROP CONSTRAINT split_rules_priority_check,
    ADD CONSTRAINT split_rules_priority_check
        CHECK (priority BETWEEN 1 AND 10),
    DROP CONSTRAINT split_rules_status_check,
    ADD CONSTRAINT split_rules_status_check
        CHECK (status IN ('draft', 'active', 'paused', 'deleted'));

DROP INDEX split_rules_wallet_unique;
DROP INDEX split_rules_beneficiary_unique;

-- Enforce at most one non-deleted split rule per destination so users can
-- delete a rule and create a new one without losing historical rule records.
CREATE UNIQUE INDEX split_rules_wallet_unique
ON split_rules(wallet_id)
WHERE wallet_id IS NOT NULL AND status <> 'deleted';

CREATE UNIQUE INDEX split_rules_beneficiary_unique
ON split_rules(beneficiary_id)
WHERE beneficiary_id IS NOT NULL AND status <> 'deleted';

CREATE INDEX idx_split_rules_user_exec_order
ON split_rules(user_id, priority ASC, created_at ASC)
WHERE status = 'active';
