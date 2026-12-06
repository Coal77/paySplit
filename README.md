# PaySplit

An automated salary distribution platform that receives a user's salary into a dedicated virtual collection account and distributes it across savings wallets and external bank beneficiaries based on priority-ordered rules.

## Overview

PaySplit automates monthly salary allocation once confirmed funds arrive in a user's dedicated collection account. Users create internal wallets (with optional savings targets), save external bank beneficiaries, configure fixed-amount or percentage-based split rules, and track every movement through a double-entry ledger, transaction history, receipts, and statements.

## Tech Stack

- **Frontend:** React + Vite *(upcoming)*
- **Backend:** Node.js + Express 5 (`ESM`)
- **Database:** PostgreSQL (`pg` driver, append-only SQL migrations)
- **Validation & Security:** Zod, `bcryptjs`, JWT Bearer auth, Helmet, `express-rate-limit`
- **Integrations:** Resend (transactional email), Dojah *(upcoming — KYC)*, Paystack *(upcoming — virtual accounts & payouts)*
- **Testing:** Node built-in test runner (`node:test`)

## Project Progress

- [x] **Phase 1 — Database Schema & Migration Runner:** 17-table relational schema including double-entry ledger (`ledger_accounts`, `ledger_transactions`, `ledger_entries`), `salary_accounts`, `wallets`, `beneficiaries`, `split_rules`, `salary_payments`, `split_executions`, `split_execution_items`, `transfers`, `verification_tokens`, `kyc_submissions`, `notifications`, `notification_preferences`, and `audit_logs`, managed by an idempotent migration runner (`npm run migrate`).
- [x] **Phase 2A — Authentication, Email Verification & Profile:** User registration, 6-digit hashed OTP email verification with brute-force lockout and resend cooldown, Bearer JWT login, forgot/reset password, profile setup (country + country-aware phone normalization), expected monthly salary day with month-end clamping, and backend authorization guards (`requireAuth`, `requireEmailVerified`, `requireKycApproved`, `requireAdmin`).
- [x] **Phase 2B — Transactional Emails & Notifications:** Resend integration, all transactional email templates with HTML escaping and account masking, database-enforced event deduplication, optional notification preferences vs mandatory security notices, and in-app notification endpoints.
- [ ] **Phase 2C — KYC Verification (Dojah Sandbox):** Nigeria BVN/NIN verification, liveness check, and verification status tracking.
- [ ] **Phase 3 — Payment Sandbox, Salary Collection Account, Wallets & Beneficiaries**
- [ ] **Phase 4 — Double-Entry Ledger Service & Split Execution Engine**
- [ ] **Phase 5 — Dashboard Aggregates, History, Receipts, Statements & Admin API**
- [ ] **Phase 6 — React + Vite Web Application**
- [ ] **Phase 7 — Production Deployment & Final Packaging**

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
6. Optional — verify live Resend email delivery:
   ```bash
   npm run test:email -- your_email@example.com
   ```

## Environment Variables

See [`server/.env.example`](server/.env.example) for the complete template.

| Variable | Description |
| --- | --- |
| `PORT` | Express server port (default `5000`) |
| `NODE_ENV` | `development`, `test`, or `production` |
| `CLIENT_URL` | Allowed frontend origin(s) for CORS |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | PostgreSQL connection settings |
| `JWT_SECRET`, `JWT_EXPIRES_IN` | Bearer JWT signing secret and expiry |
| `RESEND_API_KEY`, `EMAIL_FROM` | Resend transactional email credentials |
