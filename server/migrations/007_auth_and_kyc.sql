-- Authentication verification tokens (email OTP + password reset)
-- and KYC verification submission records.

CREATE TABLE verification_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_type VARCHAR(30) NOT NULL,
    token_hash TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT verification_tokens_type_check
        CHECK (token_type IN ('email_verification', 'password_reset')),
    CONSTRAINT verification_tokens_attempts_check
        CHECK (attempts >= 0)
);

CREATE INDEX idx_verification_tokens_user_type
ON verification_tokens(user_id, token_type, created_at DESC);

CREATE INDEX idx_verification_tokens_hash
ON verification_tokens(token_hash);

CREATE TABLE kyc_submissions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id),
    country VARCHAR(2) NOT NULL,
    id_type VARCHAR(30) NOT NULL,
    id_last4 VARCHAR(4) NOT NULL,
    id_hash TEXT NOT NULL,
    provider VARCHAR(50) NOT NULL,
    provider_reference VARCHAR(150) NOT NULL,
    identity_status VARCHAR(30) NOT NULL DEFAULT 'pending',
    liveness_status VARCHAR(30) NOT NULL DEFAULT 'not_started',
    overall_status VARCHAR(30) NOT NULL DEFAULT 'in_progress',
    failure_reason TEXT,
    provider_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    verified_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT kyc_submissions_id_type_check
        CHECK (id_type IN ('bvn', 'nin', 'passport', 'national_id', 'drivers_license')),
    CONSTRAINT kyc_submissions_identity_status_check
        CHECK (identity_status IN ('pending', 'verified', 'failed')),
    CONSTRAINT kyc_submissions_liveness_status_check
        CHECK (liveness_status IN ('not_started', 'pending', 'verified', 'failed')),
    CONSTRAINT kyc_submissions_overall_status_check
        CHECK (overall_status IN (
            'in_progress',
            'pending_review',
            'action_required',
            'approved',
            'rejected'
        )),
    CONSTRAINT kyc_submissions_provider_ref_unique
        UNIQUE (provider, provider_reference)
);

CREATE INDEX idx_kyc_submissions_user_created
ON kyc_submissions(user_id, created_at DESC);
