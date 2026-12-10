# PaySplit — Tool-Choice & Architecture Writeup

This document explains the languages, frameworks, database, third-party sandboxes, and hosting platforms chosen to build **PaySplit**, along with the alternatives considered and the engineering trade-offs behind each decision.

---

## 1. Runtime & Backend Framework: Node.js + Express 5 (`ESM`)

- **Why chosen:** JavaScript across both backend and frontend minimizes context switching under a 5–7 day delivery window while keeping shared domain conventions (integer kobo representation, JSON envelopes, Zod-validated DTOs) consistent. Express 5 natively forwards rejected promises from `async` route handlers to our centralized error middleware (`errorHandler.js`), eliminating boilerplate `try/catch` wrappers without introducing heavy framework magic.
- **Alternatives considered:** NestJS (heavier decorator/DI boilerplate for a 1-week build), Fastify (faster raw throughput, but smaller middleware ecosystem for standard Express tooling like `express-rate-limit` and `helmet`).
- **Trade-offs:** Express gives us full control over HTTP middleware ordering — critical for capturing exact raw request bytes (`express.raw`) on `/api/webhooks/paystack` for HMAC-SHA512 verification while applying a `5mb` JSON parser only on `/api/kyc/liveness` and keeping a strict `1mb` cap everywhere else.

## 2. Database & Migration Strategy: PostgreSQL + Raw `pg` + Append-Only SQL Migrations

- **Why chosen:** PaySplit is a financial ledger system where **ACID transactions, row-level locking (`SELECT ... FOR UPDATE`), partial unique indexes, CHECK constraints, and foreign-key ownership guarantees** are non-negotiable. PostgreSQL enforces financial invariants right at the storage layer:
  - Composite foreign keys (`(wallet_id, user_id)` / `(beneficiary_id, user_id)`) prevent cross-user split rules.
  - Partial unique indexes enforce at most one non-deleted split rule per destination while preserving historical execution snapshots.
  - Unique constraints on `idempotency_key` and `(provider, provider_reference)` guarantee a salary payment or transfer can never be processed twice.
- **Why raw `pg` instead of an ORM (Prisma / TypeORM / Sequelize):** Financial queries — especially `SELECT ... FOR UPDATE` balance locking, `LATERAL` ledger aggregations, `BIGINT` kobo sums, and advisory locks (`pg_advisory_lock`) in our custom idempotent migration runner (`server/src/db/migrate.js`) — are clearer, faster, and far less error-prone in explicit parameterized SQL than fighting ORM abstractions.
- **Trade-offs:** Slightly more SQL to write and maintain, repaid in full by crystal-clear query behavior, zero hidden N+1 queries, and complete confidence in transaction boundaries.

## 3. Accounting Model: Integer Kobo + Double-Entry Ledger

- **Why chosen:** Floating-point arithmetic (`0.1 + 0.2 !== 0.3`) is unacceptable in fintech. Every monetary amount in PaySplit is stored as an integer in **kobo** (`BIGINT`), and percentage split rules compute allocations from the original salary amount using **BigInt basis-point integer math with floor rounding** so rounding can never cause allocations to exceed available funds.
- **Double-entry design:** Every financial movement posts one `ledger_transactions` header and at least two append-only `ledger_entries` legs where `SUM(debits) === SUM(credits) === amount_kobo`. Account balances (`posted`, `pendingOutflow`, `available`) are always derived directly from the ledger rather than mutable cached balance columns. Reversals post explicit offsetting `reversal` transactions rather than mutating history.

## 4. Input Validation, Auth & Security: Zod, `bcryptjs`, JWT, `helmet`, `express-rate-limit`

- **Zod:** Declarative runtime schema validation at every route boundary with structured per-field error responses.
- **`bcryptjs` + Bearer JWT:** Passwords hashed with 12 bcrypt rounds; login uses a precomputed dummy hash on unknown emails to resist timing-based account enumeration; 6-digit OTP verification/reset codes are SHA-256 hashed with brute-force attempt lockouts (5 attempts) and resend cooldowns (60s).
- **HMAC-SHA256 for KYC Identifiers:** Because 11-digit Nigerian BVN/NIN numbers have a small keyspace ($10^{11}$), plain SHA-256 could be brute-forced if a database leaked. Keying `id_hash` with HMAC-SHA256 prevents offline guessing while still detecting duplicate approved IDs across accounts; only `id_last4` is stored for masked display.
- **Role & Eligibility Guards:** Backend middleware (`requireAuth`, `requireEmailVerified`, `requireKycApproved`, `requireAdmin`) enforces every restriction server-side so direct API calls cannot bypass UI controls.

## 5. KYC Sandbox: Dojah (`https://sandbox.dojah.io`)

- **Why chosen:** Dojah offers a free Nigeria-first developer sandbox supporting BVN lookup (`GET /api/v1/kyc/bvn/full`), NIN lookup (`GET /api/v1/kyc/nin`), and ML Face Liveness (`POST /api/v1/ml/liveness`) via straightforward REST APIs.
- **Alternatives considered:** SmileID, Youverify, Stripe Identity (most require business verification or paid credits for Nigeria BVN/NIN + liveness).
- **Engineering lessons & trade-offs:**
  - Live sandbox probing revealed that Dojah's `/api/v1/kyc/bvn` is a *validation* endpoint returning `{ status, confidence_value }` objects, whereas `/api/v1/kyc/bvn/full` returns full identity fields.
  - We implemented **passive REST liveness** (single webcam frame or photo upload sent server-side) rather than embedding Dojah's hosted active-liveness widget. This gave us full backend control over the resumable two-step flow (users who fail liveness can retry without re-entering BVN/NIN) and auditable state transitions, while staying ready to swap to Dojah Production keys (`api.dojah.io`) or add an active-liveness widget later with zero schema changes.
  - Biometric photos returned by Dojah are redacted before persisting `provider_metadata`, and international submissions enter `pending_review` for Admin approval rather than auto-approving without a live foreign registry check.

## 6. Payment Sandbox: Paystack (`https://api.paystack.co`)

- **Why chosen:** Paystack is the leading Nigerian payment rail with a free Test Mode (`sk_test_...`) covering Nigerian bank lists (`GET /bank`), NUBAN account resolution (`GET /bank/resolve`), customer creation (`POST /customer`), Dedicated Virtual Accounts (`POST /dedicated_account`), transfer recipients (`POST /transferrecipient`), transfers (`POST /transfer`, `GET /transfer/verify/:reference`), and HMAC-SHA512 signed webhooks.
- **Alternatives considered:** Flutterwave, Monnify (Paystack has cleaner documentation, simpler NUBAN recipient APIs, and instant Test Mode onboarding without CAC paperwork).
- **Real-world sandbox constraints handled cleanly:**
  - **Starter-business DVA & transfer restrictions:** Unregistered Paystack Starter accounts return `403` for Dedicated NUBAN (`POST /dedicated_account`) and third-party payouts (`POST /transfer`). Our backend always calls the real Paystack API first — creating real `CUS_...` customers and `RCP_...` transfer recipients — and only falls back to a clearly tagged sandbox record (`paystack_sandbox_dva` / `paystack_sandbox_transfer`) when running with a `sk_test_...` key and hitting that exact Starter restriction. Upgrading to a registered business requires zero code changes.
  - **Test Mode `/bank/resolve` daily rate limit:** Paystack tightly caps `/bank/resolve` in Test Mode. When `429` is hit during beneficiary creation, `beneficiaryService.js` gracefully falls through to `POST /transferrecipient` so beneficiaries can still be registered.
  - **Live-key safety guard:** `POST /api/admin/salary-payins` is hard-blocked (`403`) whenever `PAYSTACK_SECRET_KEY` starts with `sk_live_`, ensuring admin test pay-ins can never execute against live funds.

## 7. Transactional Email: Resend REST API

- **Why chosen:** Free developer tier with a single clean REST endpoint (`POST https://api.resend.com/emails`), zero SMTP connection-pooling issues on serverless/container hosts, and fast delivery.
- **Trade-offs & safety:** Resend's free unverified sender (`onboarding@resend.dev`) only delivers to the Resend account owner's email until a custom domain is verified. Our `emailService.js` handles that `403` cleanly without crashing endpoints and **never** exposes OTP codes in HTTP responses or frontend UI. All emails use HTML-escaped templates, masked account numbers, and database-enforced deduplication (`UNIQUE (user_id, channel, event_key)`).

## 8. PDF Receipts & Statements: `pdfkit` + Custom RFC-4180 CSV Formatter

- **Why chosen:** `pdfkit` generates real, multi-page, branded vector PDF receipts and account statements directly in Node.js without needing Chromium/Puppeteer (which is too heavy for free-tier 512MB RAM cloud instances). Our CSV exporter neutralizes spreadsheet formula injection (`=`, `+`, `-`, `@`) and reconciles summary totals directly from the exported transaction rows.

## 9. Frontend: React 19 + Vite + React Router + `lucide-react` + Custom CSS Design System

- **Why chosen:** Vite provides near-instant HMR and a lean production bundle (`~113 kB` gzipped JS, `~3 kB` gzipped CSS). A custom CSS token system built directly from the PaySplit Figma palette (`#FAF9F6` warm canvas, `#121212` obsidian surfaces, `#33A7F5` azure accent, `#FFFFFF` cards) keeps styling fast, accessible, responsive, and easy to inspect without heavyweight UI kit overrides.

## 10. Automated Testing: Node Built-In Test Runner (`node:test`)

- **Why chosen:** Zero extra test-runner dependencies, native ESM support, and fast execution. PaySplit includes **47 automated unit and integration tests** across 14 suites covering auth/OTP lockout, notifications deduplication, Dojah KYC flows, Paystack DVA/wallets/beneficiaries, double-entry balance invariants, priority/insufficient-funds split execution, transfer reconciliation/safe retry, signed webhooks, receipts/statements, and Admin RBAC + live-key guards.

## 11. Hosting & Deployment (Free Tier): Vercel (Frontend) + Render (Backend + PostgreSQL)

- **Why chosen:**
  - **Vercel (Free Hobby tier):** Zero-config Vite React builds, global CDN, automatic HTTPS, and clean SPA routing via `client/vercel.json`.
  - **Render (Free tier — or Render Web Service + Neon Free PostgreSQL):** Native Node.js service with `render.yaml` Infrastructure-as-Code, automatic `npm run start:prod` migration execution before serving traffic, built-in `/api/health` checks, and managed TLS PostgreSQL via `DATABASE_URL`.
- **Trade-offs:** Free-tier Render web services spin down after 15 minutes of inactivity (~30–50s cold start on first request). If using Render's free Postgres (which expires after 30 days), pairing Render Web Service with **Neon's free permanent PostgreSQL tier** keeps the live demo database alive indefinitely at $0 cost.
