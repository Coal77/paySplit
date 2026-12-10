# PaySplit

An automated salary distribution platform that receives a user's salary into a dedicated virtual collection account and distributes it across savings wallets and external bank beneficiaries based on priority-ordered rules.

## Overview

PaySplit automates monthly salary allocation once confirmed funds arrive in a user's dedicated collection account. Users create internal wallets (with optional savings targets), save external bank beneficiaries, configure fixed-amount or percentage-based split rules, and track every movement through a double-entry ledger, transaction history, receipts, and statements.

### Documentation & Deliverables
- **[Tool-Choice & Architecture Writeup](TOOL-CHOICES.md)** — Stack decisions, sandbox trade-offs, and engineering rationale
- **[Deployment & Demo Video Guide](DEPLOYMENT.md)** — Free-tier Render + PostgreSQL + Vercel setup & 3–5 minute demo walkthrough script

### Architecture & Financial Controls
- **Double-Entry Ledger (`BIGINT` Kobo):** Every movement posts balanced append-only `DEBIT`/`CREDIT` entries where `SUM(debits) === SUM(credits)`. Balances (`posted`, `pendingOutflow`, `available`) are computed directly from the ledger with `SELECT ... FOR UPDATE` row locking to prevent double-spends.
- **Deterministic Priority Split Engine:** Rules execute in `(priority ASC, created_at ASC)` order. Percentages always compute from the original confirmed salary using BigInt floor basis-point math. Insufficient funds trigger full-or-skip (`skipped_insufficient_funds`) while remaining rules continue evaluating; unallocated funds remain in the salary collection account.
- **Idempotency & Transfer Safety:** Salary pay-ins, manual `Run Now` splits, wallet-to-salary returns, and external transfers are protected by unique idempotency keys. Uncertain/timed-out transfers hold funds in `pendingOutflow` and block retries until reconciled against Paystack. Admin sandbox pay-ins are hard-blocked (`403`) whenever live Paystack keys (`sk_live_...`) are configured.

## Tech Stack

- **Frontend:** React + Vite (`react-router-dom`, `lucide-react`)
- **Backend:** Node.js + Express 5 (`ESM`)
- **Database:** PostgreSQL (`pg` driver, append-only SQL migrations)
- **Validation & Security:** Zod, `bcryptjs`, JWT Bearer auth, Helmet, `express-rate-limit`
- **Integrations:** Resend (transactional email), Dojah (KYC & liveness sandbox), Paystack (virtual accounts, banks & recipients sandbox)
- **Testing:** Node built-in test runner (`node:test`)

## Project Progress

- [x] **Phase 1 — Database Schema & Migration Runner:** 17-table relational schema including double-entry ledger (`ledger_accounts`, `ledger_transactions`, `ledger_entries`), `salary_accounts`, `wallets`, `beneficiaries`, `split_rules`, `salary_payments`, `split_executions`, `split_execution_items`, `transfers`, `verification_tokens`, `kyc_submissions`, `notifications`, `notification_preferences`, and `audit_logs`, managed by an idempotent migration runner (`npm run migrate`).
- [x] **Phase 2A — Authentication, Email Verification & Profile:** User registration, 6-digit hashed OTP email verification with brute-force lockout and resend cooldown, Bearer JWT login, forgot/reset password, profile setup (country + country-aware phone normalization), expected monthly salary day with month-end clamping, and backend authorization guards (`requireAuth`, `requireEmailVerified`, `requireKycApproved`, `requireAdmin`).
- [x] **Phase 2B — Transactional Emails & Notifications:** Resend integration, all transactional email templates with HTML escaping and account masking, database-enforced event deduplication, optional notification preferences vs mandatory security notices, and in-app notification endpoints.
- [x] **Phase 2C — KYC Verification (Dojah Sandbox):** Two-step resumable KYC flow with Nigeria BVN/NIN live verification (`GET /api/v1/kyc/bvn/full`, `GET /api/v1/kyc/nin`), international document submission, Dojah face liveness verification (`POST /api/v1/ml/liveness`), HMAC-SHA256 identity hashing & last-4 masking, duplicate approved ID protection, mandatory status email/in-app notifications, and audit logging.
- [x] **Phase 3 — Payment Sandbox, Salary Collection Account, Wallets & Beneficiaries:** Paystack sandbox client (banks, account resolution, customer creation, Dedicated Virtual Accounts with Starter-account sandbox fallback, transfer recipients, webhook signature verification), idempotent salary account provisioning paired with double-entry ledger accounts, wallets CRUD with ledger-derived balances & non-empty archive protection, and beneficiaries CRUD with masked account numbers & Paystack recipient revalidation.
- [x] **Phase 4 — Double-Entry Ledger Service & Split Execution Engine:** Authoritative zero-sum double-entry ledger service (`FOR UPDATE` balance locking, idempotency, offsetting reversals), idempotent Wallet-to-Salary returns, split rules CRUD (draft/active/paused/soft-delete, one rule per destination, priority 1–10 with tie-breaker), priority-ordered automatic & manual (`Run Now`) split execution with BigInt floor percentage math from original salary and insufficient-funds skipping, Paystack transfer initiation/reconciliation/safe retry, and HMAC-SHA512 signed Paystack webhooks (`charge.success`, `transfer.success`, `transfer.failed`, `transfer.reversed`).
- [x] **Phase 5 — Dashboard Aggregates, History, Receipts, Statements & Admin API:** Ledger-derived customer dashboard (`/api/dashboard`), searchable/filterable transaction history (`/api/transactions`), JSON & PDF receipts (`pdfkit`), reconciled CSV & PDF statements with formula-injection protection, and RBAC-protected Admin API (`/api/admin/*`) including platform metrics, user eligibility inspection, KYC review, admin-initiated sandbox salary pay-ins sharing the live split engine, audit logs, and an idempotent admin seed script (`npm run seed:admin`).
- [x] **Phase 6 — React + Vite Web Application:** Full responsive customer web app and separate Admin Console built on the PaySplit Figma palette (`#FAF9F6`, `#121212`, `#33A7F5`), covering Auth (register, 6-digit OTP verify, login, forgot/reset password), Dashboard with copyable salary account & `Run Now` preview modal, 3-step resumable Dojah KYC with live webcam capture + image upload, Wallets CRUD + Move to Salary Account, Beneficiaries CRUD with live Paystack NUBAN lookup, Split Rule builder + Split History breakdown with transfer reconcile/retry, searchable Transactions with PDF receipts and CSV/PDF statement downloads, Settings & Notification Preferences, and the RBAC-protected Admin Console with Sandbox Salary Pay-In testing.
- [x] **Phase 7 — Production Deployment & Final Packaging:** Cloud PostgreSQL (`DATABASE_URL` + TLS) & reverse-proxy (`trust proxy`) hardening, graceful shutdown, `start:prod` auto-migration startup, Vercel SPA rewrites (`client/vercel.json`), Render Blueprint (`render.yaml`), required Tool-Choice Writeup (`TOOL-CHOICES.md`), and Deployment + Demo Video Guide (`DEPLOYMENT.md`).

## Implemented API Endpoints

### Health
- `GET /api/health` — API and PostgreSQL connectivity check

### Authentication (`/api/auth`)
- `POST /api/auth/register` — Register a new user and send a 6-digit email verification code
- `POST /api/auth/verify-email` — Verify 6-digit OTP and issue a Bearer JWT
- `POST /api/auth/resend-verification` — Resend verification code (rate-limited with cooldown)
- `POST /api/auth/login` — Authenticate a verified user and issue a Bearer JWT
- `POST /api/auth/forgot-password` — Request a 6-digit password reset code
- `POST /api/auth/reset-password` — Reset password using a valid reset code
- `GET /api/auth/me` — Fetch the authenticated user's profile and onboarding status

### Profile (`/api/profile`)
- `PATCH /api/profile` — Update name, country, and phone number
- `PATCH /api/profile/salary-day` — Set or update expected monthly salary day (`1–31`)
- `POST /api/profile/change-password` — Change password with current-password verification

### Notifications (`/api/notifications`)
- `GET /api/notifications` — List in-app notifications and unread count
- `PATCH /api/notifications/:id/read` — Mark a notification as read
- `PATCH /api/notifications/read-all` — Mark all notifications as read
- `GET /api/notifications/preferences` — Retrieve notification preferences
- `PATCH /api/notifications/preferences` — Update optional notification preferences

### KYC Verification (`/api/kyc`)
- `GET /api/kyc/status` — Fetch current KYC status, country-specific requirements, latest masked submission, and next step
- `POST /api/kyc/identity` — Verify Nigeria BVN or NIN via Dojah sandbox (or submit international ID details)
- `POST /api/kyc/liveness` — Run Dojah face liveness verification (resumable & retryable without repeating identity submission)

### Salary Collection Account (`/api/salary-account`)
- `GET /api/salary-account` — Fetch the user's dedicated salary account and authoritative ledger balance
- `POST /api/salary-account/provision` — Idempotently provision a Paystack-backed salary collection account + paired ledger account *(requires approved KYC)*

### Wallets (`/api/wallets`)
- `GET /api/wallets` — List active savings wallets with ledger balances, target progress, and linked split rules
- `POST /api/wallets` — Create a wallet and its paired double-entry ledger account
- `GET /api/wallets/:id` — View wallet detail, totals, target progress, linked rule, and recent activity
- `PATCH /api/wallets/:id` — Update wallet details or optional savings target
- `POST /api/wallets/:id/move-to-salary` — Idempotently move available wallet funds back to the dedicated salary collection account *(requires approved KYC)*
- `DELETE /api/wallets/:id` — Soft-archive an empty wallet (blocked if balance is non-zero or pending transactions exist)

### Banks & Beneficiaries (`/api/banks`, `/api/beneficiaries`)
- `GET /api/banks` — List supported Nigerian banks from Paystack (cached, filterable via `?search=`)
- `POST /api/banks/resolve` — Resolve and verify a 10-digit NUBAN account number via Paystack
- `GET /api/beneficiaries` — List active beneficiaries (account numbers masked by default)
- `POST /api/beneficiaries` — Verify bank details, register a Paystack transfer recipient (`RCP_...`), and save beneficiary
- `GET /api/beneficiaries/:id` — View beneficiary details, linked split rule, and recent transfers
- `PATCH /api/beneficiaries/:id` — Update beneficiary details (revalidates with Paystack if bank/account changes)
- `DELETE /api/beneficiaries/:id` — Soft-archive beneficiary while preserving transfer history

### Split Rules (`/api/split-rules`)
- `GET /api/split-rules` — List split rules in execution order (`priority ASC, created_at ASC`, filterable by `?status=all|active|paused|draft`)
- `POST /api/split-rules` — Create a fixed or percentage split rule (one per destination; unverified users may save drafts)
- `GET /api/split-rules/:id` — View rule configuration and historical execution items
- `PATCH /api/split-rules/:id` — Reconfigure rule name, method, value, priority, or status
- `POST /api/split-rules/:id/activate` — Activate a draft rule *(requires approved KYC)*
- `POST /api/split-rules/:id/pause` — Pause an active rule
- `POST /api/split-rules/:id/resume` — Resume a paused rule *(requires approved KYC)*
- `DELETE /api/split-rules/:id` — Soft-delete rule while preserving execution history

### Split Execution, History & Webhooks (`/api/splits`, `/api/webhooks`)
- `GET /api/splits/preview` — Non-mutating preview of `Run Now` allocations against current available salary balance
- `POST /api/splits/run` — Execute manual `Run Now` split idempotently *(requires approved KYC)*
- `GET /api/splits` — List past automatic and manual split executions
- `GET /api/splits/:id` — View full execution breakdown, per-rule items, skip reasons, and transfer statuses
- `POST /api/splits/transfers/:transferId/reconcile` — Reconcile an open or uncertain external transfer with Paystack
- `POST /api/splits/transfers/:transferId/retry` — Safely retry a confirmed failed transfer (blocked until uncertain transfers are reconciled)
- `POST /api/webhooks/paystack` — HMAC-SHA512 verified Paystack webhook handler (`charge.success`, `transfer.success`, `transfer.failed`, `transfer.reversed`)

### Dashboard & Transactions (`/api/dashboard`, `/api/transactions`)
- `GET /api/dashboard` — Authoritative period-filtered dashboard summary, onboarding prompts, expected salary schedule, wallets, recent splits, recent transactions, and `Run Now` eligibility
- `GET /api/transactions` — Searchable and filterable central transaction history (`txType`, `status`, `walletId`, `beneficiaryId`, `from`, `to`, `search`)
- `GET /api/transactions/:id` — Full transaction detail with double-entry ledger legs and next-step guidance
- `GET /api/transactions/:id/receipt` — Downloadable receipt for completed transactions (`?format=json|pdf`)
- `GET /api/transactions/statement` — Reconciled account statement download (`?format=csv|pdf`)

### Admin API (`/api/admin` — *requires `admin` role*)
- `GET /api/admin/overview` — Platform user counts, verification breakdown, confirmed salary volume (live vs sandbox test), and recent admin pay-in runs
- `GET /api/admin/users` — Searchable/filterable user list with pay-in eligibility status and reasons
- `GET /api/admin/users/:id` — Detailed user inspection (profile, masked KYC, salary account, wallets, masked beneficiaries, split rules, salary history, split executions)
- `PATCH /api/admin/users/:id/kyc` — Approve or reject a pending KYC submission with audit logging and mandatory email notification
- `GET /api/admin/salary-transactions` & `GET /api/admin/salary-transactions/:id` — Platform-wide salary payment log and split breakdown inspection
- `GET /api/admin/salary-payins` & `POST /api/admin/salary-payins` — List and initiate idempotent sandbox salary pay-ins for eligible users (executes the live split engine)
- `GET /api/admin/audit-logs` — Filterable immutable audit log feed
- `GET /api/admin/profile`, `PATCH /api/admin/profile`, `POST /api/admin/change-password` — Admin profile and password management

## Getting Started

### Prerequisites
- Node.js (v20+)
- PostgreSQL (v14+)

### Backend Setup

1. Navigate to the backend directory and install dependencies:
   ```bash
   cd server
   npm install
   ```
2. Create your local environment file from the template:
   ```bash
   cp .env.example .env
   ```
   Fill in your PostgreSQL credentials, a strong `JWT_SECRET`, and your `RESEND_API_KEY`.
3. Run database migrations:
   ```bash
   npm run migrate
   ```
4. Start the development server:
   ```bash
   npm run dev
   ```
5. Run automated tests:
   ```bash
   npm test
   ```
6. Optional — seed an admin user and verify live Resend email, Paystack sandbox, and Dojah KYC sandbox connectivity:
   ```bash
   npm run seed:admin -- admin@paysplit.app AdminPass123!
   npm run test:email -- your_email@example.com
   npm run test:paystack
   npm run test:dojah
   ```

### Frontend Setup

1. Navigate to the frontend directory and install dependencies:
   ```bash
   cd client
   npm install
   ```
2. Start the Vite development server (proxies `/api` to `http://localhost:5000` automatically):
   ```bash
   npm run dev
   ```
3. Build for production:
   ```bash
   npm run build
   ```

## Environment Variables

See [`server/.env.example`](server/.env.example) for the complete template.

| Variable | Description |
| --- | --- |
| `PORT` | Express server port (default `5000`) |
| `NODE_ENV` | `development`, `test`, or `production` |
| `CLIENT_URL` | Allowed frontend origin(s) for CORS |
| `DATABASE_URL`, `DB_SSL` | Managed cloud PostgreSQL connection string and TLS flag (used on Render / Neon) |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | Local PostgreSQL connection settings (used when `DATABASE_URL` is unset) |
| `JWT_SECRET`, `JWT_EXPIRES_IN` | Bearer JWT signing secret and expiry |
| `RESEND_API_KEY`, `EMAIL_FROM` | Resend transactional email credentials |
| `PAYSTACK_SECRET_KEY`, `PAYSTACK_BASE_URL`, `PAYSTACK_DVA_BANK` | Paystack sandbox credentials and preferred DVA bank (`test-bank` in test mode) |
| `DOJAH_APP_ID`, `DOJAH_SECRET_KEY`, `DOJAH_BASE_URL` | Dojah KYC sandbox App ID, test Private Key, and sandbox base URL (`https://sandbox.dojah.io`) |
