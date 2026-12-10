# PaySplit — Free-Tier Deployment & Demo Video Guide

This guide walks through deploying PaySplit to free production hosting (**Vercel** for the React frontend + **Render** for the Express API + **Neon** or **Render** for PostgreSQL) and recording a crisp 3–5 minute assessment demo video.

---

## Part 1 — Deploy PostgreSQL + Backend API (Free Tier)

### Option A: 1-Click Render Blueprint (`render.yaml`)
1. Go to [render.com](https://render.com) → **New +** → **Blueprint**.
2. Connect your GitHub repository (`Coal77/paySplit`) and select the `main` branch.
3. Render automatically reads [`render.yaml`](render.yaml) and provisions:
   - `paysplit-db` (PostgreSQL)
   - `paysplit-api` (Node.js web service running `npm run start:prod`, which executes `node src/db/migrate.js` automatically before starting Express)
4. Fill in the secret environment variables prompted by Render:
   - `CLIENT_URL` — your Vercel frontend URL once deployed (e.g. `https://paysplit-web.vercel.app`)
   - `RESEND_API_KEY` — your Resend API key
   - `PAYSTACK_SECRET_KEY` — your Paystack **Test** secret key (`sk_test_...`)
   - `DOJAH_APP_ID` — your Dojah sandbox App ID
   - `DOJAH_SECRET_KEY` — your Dojah sandbox Private Key
5. Click **Apply**. Once live, verify:
   ```
   GET https://<your-render-service>.onrender.com/api/health
   ```
   Expected: `{"status":"success","message":"PaySplit API is running","databaseTime":"..."}`

### Option B: Permanent Free Database with Neon + Render Web Service
*(Recommended if you want the database to stay active beyond Render's 30-day free DB expiry.)*
1. Create a free database at [neon.tech](https://neon.tech) and copy the **Connection String** (`postgresql://...?sslmode=require`).
2. On [render.com](https://render.com) → **New +** → **Web Service** → select `Coal77/paySplit`:
   - **Root Directory:** `server`
   - **Build Command:** `npm install`
   - **Start Command:** `npm run start:prod`
   - **Health Check Path:** `/api/health`
3. Add environment variables:
   - `NODE_ENV=production`
   - `DATABASE_URL=<your Neon connection string>`
   - `DB_SSL=true`
   - `JWT_SECRET=<random 48-char string>`
   - `JWT_EXPIRES_IN=1d`
   - `CLIENT_URL=https://<your-vercel-domain>.vercel.app`
   - `RESEND_API_KEY=<your key>`
   - `EMAIL_FROM=PaySplit <onboarding@resend.dev>` *(or your verified Resend domain)*
   - `PAYSTACK_SECRET_KEY=sk_test_...`
   - `PAYSTACK_BASE_URL=https://api.paystack.co`
   - `PAYSTACK_DVA_BANK=test-bank`
   - `DOJAH_APP_ID=<your App ID>`
   - `DOJAH_SECRET_KEY=<your Private Key>`
   - `DOJAH_BASE_URL=https://sandbox.dojah.io`

### Seed an Admin Account on Your Cloud Database
From your local machine (pointing `DATABASE_URL` at your cloud Postgres URL once):
```powershell
cd server
$env:DATABASE_URL="postgresql://..."
$env:DB_SSL="true"
npm.cmd run seed:admin -- admin@paysplit.app StrongAdminPass123!
```
*(Or run `npm run seed:admin` inside Render's Web Service Shell tab if on a paid plan.)*

### Optional: Configure Paystack Test Webhook URL
In your Paystack Dashboard (**Test Mode → Settings → API Keys & Webhooks**):
- Set **Test Webhook URL** to: `https://<your-render-service>.onrender.com/api/webhooks/paystack`

---

## Part 2 — Deploy Frontend on Vercel (Free Hobby Tier)

1. Go to [vercel.com](https://vercel.com) → **Add New → Project** → import `Coal77/paySplit`.
2. Configure:
   - **Root Directory:** `client`
   - **Framework Preset:** `Vite`
   - **Build Command:** `npm run build`
   - **Output Directory:** `dist`
3. Add environment variable:
   - `VITE_API_URL=https://<your-render-service>.onrender.com/api`
4. Click **Deploy**. (`client/vercel.json` automatically handles React Router client-side SPA rewrites.)
5. Copy your live Vercel URL (e.g. `https://paysplit-xyz.vercel.app`), go back to Render → `paysplit-api` → **Environment**, set `CLIENT_URL` to that exact Vercel URL (no trailing slash), and save to trigger a quick redeploy.

---

## Part 3 — 3–5 Minute Demo Video Script

Keep the demo brisk, confident, and focused on the live working product (~4 minutes):

1. **0:00 – 0:30 | Intro & Signup:**
   - Open the live Vercel URL. Briefly state PaySplit's purpose (dedicated salary collection account → priority-ordered automated splits across wallets & external beneficiaries backed by a double-entry ledger).
   - Register a new user (or sign in to a fresh account) and show 6-digit OTP email verification.
2. **0:30 – 1:15 | Onboarding & Real Dojah Sandbox KYC:**
   - Show the Dashboard onboarding prompt and KYC restriction (financial actions locked before KYC).
   - Navigate to **Verification (KYC)**: complete Country (`NG`) + Phone, verify sandbox BVN (`22222222222`) or NIN (`70123456789`) live via Dojah, capture a webcam selfie for Dojah liveness → status flips to **Approved**.
3. **1:15 – 2:15 | Salary Account, Wallets, Beneficiaries & Split Rules:**
   - Return to Dashboard → click **Provision Salary Account** (creates real Paystack customer `CUS_...` + dedicated collection account) → copy account number.
   - Create 2 **Wallets** (one with a savings target) and 1 **Beneficiary** (Paystack live bank list + recipient `RCP_...`).
   - Open **Splits & Rules** and configure 3 priority-ordered rules (e.g., P1: `10%` to Emergency Wallet, P2: Fixed `₦500,000` to Rent Wallet, P3: `25%` to Beneficiary) so the viewer sees percentage-of-original-salary AND full-or-skip insufficient funds in action.
4. **2:15 – 3:15 | Live End-to-End Salary Pay-In via Admin Console:**
   - Switch to the separate **Admin Console** (`/admin`) in an incognito tab.
   - Briefly show **Overview** (metrics, Sandbox Mode badge), **Users & KYC** (eligibility flags), then open **Salary Pay-In Test**.
   - Select the verified user, preview their active rules, enter **`₦400,000`**, and click **Confirm Sandbox Salary Pay-In**.
   - Highlight the live split breakdown: P1 `₦40,000` succeeded, P2 `₦500,000` cleanly **skipped (insufficient funds)** without partial fill, P3 `₦100,000` (25% of original `₦400k`) succeeded, leaving `₦260,000` in the salary account (`partially completed`).
5. **3:15 – 4:15 | Customer Balances, Run Now, Wallet Return, Receipts & Statements:**
   - Return to Customer **Dashboard**: show reconciled KPIs (no double-counting internal allocations), **Wallets** target progress, **Move to Salary Account**, and **Preview & Run Now**.
   - Open **Transactions**: inspect a transaction's balanced **DEBIT / CREDIT** ledger legs, download a **PDF Receipt**, and download a **CSV/PDF Statement**.
   - Close with a 15-second summary of your automated test suite (47 tests passing) and architecture!
