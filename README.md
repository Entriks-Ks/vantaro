# VANTARO

React landing page (`client`) and Node.js API (`server`).

## Structure

```
client/   Vite + React frontend
server/   Express API
```

## Run

Install dependencies in both folders, then start them together from the repo root:

```bash
npm install
npm run install:all
npm run dev
```

- Frontend: [http://localhost:5173](http://localhost:5173)
- API: [http://localhost:3001](http://localhost:3001)

Or start them separately:

```bash
npm run dev:client
npm run dev:server
```

Vite proxies `/api` requests to the server during development.

## Deploy (Vercel + Render)

Same pattern as Entriks HR: frontend domains are allowed in code; API URL defaults in production.

| Part | Host | Root |
|------|------|------|
| Frontend (`client`) | [Vercel](https://vercel.com) | `client` |
| API (`server`) | [Render](https://render.com) | `server` |

### 1. Render (API)

1. New **Web Service** → connect this repo (or use `render.yaml`).
2. **Root Directory:** `server`
3. **Build:** `npm install` · **Start:** `npm start`
4. **Health check:** `/api/health`
5. Set env vars (see `server/.env.example`):

```env
FRONTEND_URL=https://www.vantaro.io
API_PUBLIC_URL=https://vantaro.onrender.com
SUPABASE_URL=...
SUPABASE_ANON_KEY=...
SUPABASE_SERVICE_ROLE_KEY=...
EMAIL_FROM=VANTARO <noreply@your-verified-domain.com>
EMAIL_FROM_LEADS=VANTARO Leads <lead@vantaro.io>
RESEND_API_KEY=...
ADMIN_EMAILS=you@your-domain.com
PROCREDIT_API_BASE_URL=...
PROCREDIT_MERCHANT_ID=...
PROCREDIT_CERT_PEM=...
PROCREDIT_KEY_PEM=...
PROCREDIT_CA_PEM=...
PROCREDIT_TEST_MODE=1
```

`FRONTEND_URL` is optional for CORS — `vantaro.io` / `www.vantaro.io` are already allowed in code. Set it so email links use the right host.

### 2. Vercel (frontend)

1. New project → this repo.
2. **Root Directory:** `client`
3. Framework: Vite. Build: `npm run build` · Output: `dist`
4. Optional env (defaults to `https://vantaro.onrender.com` in production builds):

```env
VITE_API_URL=https://vantaro.onrender.com
```

Locally leave `VITE_API_URL` unset so the Vite proxy still works.

## Supabase

The API uses one Supabase project at a time via `server/.env`:

- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`

Keep both Vantaro-Development and Vantaro-Production blocks in that file. Comment out the unused one. Restart the server after switching. Check `GET /api/health` — `supabase.configured` and `supabase.reachable` should be `true`.

### Leads table

Lead records live in Postgres (`public.leads`). The API uses the service role; RLS is on with no anon/authenticated policies.

Run [`server/supabase/leads.sql`](server/supabase/leads.sql) in the **SQL Editor** of each Supabase project you use (Development and Production). Then run [`server/supabase/lead_requests.sql`](server/supabase/lead_requests.sql) for Berater-Anforderungen. Existing projects also need [`server/supabase/lead_workflow.sql`](server/supabase/lead_workflow.sql) (request statuses, complaints, refunds). After that, run [`server/supabase/lead_scope.sql`](server/supabase/lead_scope.sql) so leads and requests are split into **deutschlandweit** and **regional**. Then run [`server/supabase/lead_payments.sql`](server/supabase/lead_payments.sql) and [`server/supabase/lead_payments_procredit.sql`](server/supabase/lead_payments_procredit.sql) for ProCredit checkout (pending invoices + gateway order fields). Then run [`server/supabase/lead_follow_up.sql`](server/supabase/lead_follow_up.sql) for Termin / Wiedervorlage timestamps and reminder mail. Re-run the workflow script after pulling this change so complaint statuses become `pending | approved | declined` and `admin_note` exists. Repeat after switching projects.

### IT Support console

IT Support has its own interface at **`/it-support`** (separate from the Berater/Admin portal) for leads, appointments, users, payments, integrations, system errors and an activity log.

1. Run [`server/supabase/it_support.sql`](server/supabase/it_support.sql) in each Supabase project. It creates `it_support_audit_log` (every console change: who, when, why, before/after) and `system_events` (server errors and warnings, captured automatically from `console.error` / `console.warn`). Console changes are refused until the activity log exists.
2. Put the IT Support login(s) in `IT_SUPPORT_EMAILS` (comma-separated, works like `ADMIN_EMAILS`) in `server/.env` and on Render. The account gets the `it_support` role on its next request and lands on `/it-support` after login.

The console is in **English by default** with a DE/EN switch in its sidebar (remembered per browser). English exists only in this console; the rest of VANTARO stays German. Activity-log entries are stored in both languages (`summary`, `summary_en`).

The console is for the IT Support role only; admins work in the admin portal and cannot open it. IT Support can correct, reset, reassign and delete records, resolve login problems, re-check payments with the bank and test integrations. For users who never receive the verification email, *Users → Actions → Create confirmation code* creates a 6-digit code (valid 24 h, 3 or 7 days) that IT Support passes on personally; a note is required, and only a hash is stored – the code itself never appears in the activity log. (`server/scripts/manual-verification-code.js` remains for addresses that have no account yet.) It cannot change prices, discounts, complaint decisions or roles, and cannot modify admin or IT Support accounts. Destructive actions require a written reason, which is stored in the activity log.

### ProCredit payments

Berater buy lead packages on **Mein Paket** via ProCredit Hosted Payment Page (one-time Purchase only). See [`server/docs/procredit-onboarding.md`](server/docs/procredit-onboarding.md) for bank onboarding, CSR, and env vars (`PROCREDIT_*`, `API_PUBLIC_URL`).

Registration sends a **6-digit code via Resend**. Set `RESEND_API_KEY` and `EMAIL_FROM` in `server/.env`. `EMAIL_FROM` must use a domain that is **verified** in the Resend dashboard. Wiedervorlage reminders use the same key and `EMAIL_FROM_LEADS` (e.g. `VANTARO Leads <lead@vantaro.io>`).

## Header

The hero keeps the original German headline, lede, and CTAs. `DarkVeil` fills the header/hero background (`hueShift={46}`, scanlines on) via `ogl`.
