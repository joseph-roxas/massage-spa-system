# Massage Spa System

Booking, sales, payroll, staff records, inventory, a phonebook and reporting for a single massage spa branch. Guides for everyday use are in the app under **Help**.

- Domain vocabulary: [GLOSSARY.md](GLOSSARY.md)
- Plan, status and what comes next: [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) (start at its last section; §14.0 has a table of what is merged and live)
- Architecture decisions: [docs/adr/](docs/adr/)

| Folder | What | Runs on |
|---|---|---|
| `UI/` | React + Vite front desk app | Cloudflare Pages |
| `API/` | Hono REST API | Cloudflare Workers |
| `DB/` | Drizzle schema, D1 migrations, seed | Cloudflare D1 |
| `packages/domain` | Pure business rules (pricing, commission, payroll…) | shared |

## Technical details

| | |
|---|---|
| **Layout** | npm workspaces: `UI`, `API`, `DB`, `packages/domain`. TypeScript 5.9, strict. Node 22 or later. |
| **UI** | React 18, Vite 8, React Router 7, TanStack Query 5, Tailwind 4, ExcelJS (loaded on demand). Cloudflare Pages. |
| **API** | Hono 4 with Zod 4 validation, 304 endpoints under `/api/v1`. Cloudflare Workers. Pages forwards `/api` to it, so both share one address. |
| **Database** | Cloudflare D1 (SQLite) through Drizzle 0.45. 71 tables and 57 migrations, the latest `0056_standard_vouchers`. Money is stored in whole centavos. |
| **Business rules** | `@spa/domain`: plain functions for pricing, pay, tax, leave and permissions, used by both UI and API. |
| **Login** | Passwords hashed with PBKDF2 (100,000 rounds). 16-hour sessions in a secure cookie; only a hash of the token is stored. Clock-in uses PINs on a marked device. |
| **Access** | Three roles: Super Admin, Receptionist, Reliever. The same capability list drives the API checks and the menus. |
| **Audit** | Audited changes are written in the same batch as their log entry, with before, after and reason. |
| **Scheduled jobs** | 1:00am Manila: recurring Expense and Royalty drafts. 6:00am: Auto Clock-out. |
| **Live updates** | By polling: the Front Desk every 15 seconds, attendance every 30, Needs Attention every 60. |
| **Tests** | Vitest: 343 domain and 332 API. API tests run in the Workers runtime against a real local D1 with every migration applied. |
| **Delivery** | GitHub Actions: CI on pull requests and `main`, separate DB, API and UI deploys, and Deploy all. Production is the only deployed environment. |
| **Size** | About 14,000 lines of API, 21,000 of UI, 3,750 of domain rules and 10,300 of tests. 13 decision records and a glossary. |

## Run locally

Requires Node 22+.

```bash
npm install
npm run dev
```

This applies migrations to a local D1 database (`.wrangler-state/`), then starts the API on http://localhost:8787 and the UI on http://localhost:5173.

Create a Super Admin login for the local database (asks for name, email and password):

```bash
npm run admin:create -w API
```

Locally, "new user request" notifications are printed in the API's console instead of emailed.

Other commands:

```bash
npm test            # domain unit tests + API tests against a local D1
npm run lint
npm run typecheck
npm run build
npm run db:generate # after editing DB/schema, generate a new migration
```

## Deploy (GitHub Actions → Cloudflare)

| Workflow | Runs when |
|---|---|
| `CI` | every PR and push to `main` |
| `Deploy DB` | push to `main` changing `DB/migrations/**`, or manually |
| `Deploy API` | push to `main` changing `API/**`, `packages/**` or `DB/schema/**`, or manually |
| `Deploy UI` | push to `main` changing `UI/**` or `packages/**`, or manually |
| `Deploy all` | manually; runs DB → API → UI in order |

Migrations must stay backwards-compatible with the running API, since DB and API can deploy independently. Never edit one that has been pushed: it may already be on production, so add a new one.

This repository is public: no staff names, pay or contact details in code, tests, migrations or documents. To check what is live, open `https://massage-spa-ui.pages.dev/api/v1/health`, which reports the latest migration.

### One-time Cloudflare setup

The easy way: run the guided setup in Git Bash from the repo folder. It opens each page, says what to click, and runs the commands for you:

```bash
bash scripts/go-live-setup.sh
```

It saves the account and database ids (not the token) to `.deploy.env`, which is never committed. The same steps by hand:


1. Create a free Cloudflare account.
2. Create the database and note its id:
   ```bash
   npx wrangler login
   npx wrangler d1 create massage-spa-db
   ```
3. Create an API token (My Profile → API Tokens → Create Token → *Edit Cloudflare Workers* template, plus **D1: Edit** and **Cloudflare Pages: Edit**).
4. In the GitHub repo → Settings → Secrets and variables → Actions:
   - Secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`
   - Variable: `D1_DATABASE_ID` (the id from step 2)
5. Run the **Deploy all** workflow. The app is then at `https://massage-spa-ui.pages.dev`.
6. Create the production Super Admin login:
   ```bash
   D1_DATABASE_ID=<id from step 2> npm run admin:create -w API -- --remote
   ```
   It asks for the name, email and password. Run it again with the same email any time to reset the Super Admin password; a different email makes a second Super Admin.
7. Log in and open **Settings → Hidden pages → Go-live**: it lists what is left (staff and PINs, the receptionist's rate and login, stock count, Cash Advance balances, paper vouchers) and the Sunday to start on. **Paper backup** in the menu prints the sheet for days the internet is down.

### Vault Code (optional)

Only for a shop with a vault. It keeps the vault's code encrypted, for the Super Admin and the Receptionist to look up on **Cash**. On Cloudflare, open the Worker `massage-spa-api` → Settings → Variables and Secrets and add `VAULT_KEY` as a **Secret** with at least 32 random characters. Then enter the code under **Settings → Business**. Without the key, nothing about a vault shows on Cash. If the key is lost or changed, set a new one and enter the code again. Locally, `npm run dev` sets a key for development only.

### Approval emails (optional)

New user requests always appear under **Settings → Users → Pending requests**. To also email them to the Super Admin, add a domain to Cloudflare, enable Email Routing, verify `<superadmin_email>` as a destination, then in `API/wrangler.toml` set `EMAIL_FROM` and uncomment the `[[send_email]]` block. See [ADR 0002](docs/adr/0002-approval-email-admin-only.md).
