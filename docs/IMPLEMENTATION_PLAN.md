# Implementation Plan — Massage Spa Booking & Management System

Vocabulary follows [GLOSSARY.md](../GLOSSARY.md). Architecture decisions: [ADR 0001](adr/0001-cloudflare-d1-workers-pages.md) (Cloudflare D1/Workers/Pages), [ADR 0002](adr/0002-approval-email-admin-only.md) (user approval), [ADR 0003](adr/0003-day-close-counts-all-sales-cash.md) (Day Close), [ADR 0004](adr/0004-clock-in-on-front-desk-device-without-login.md) (Front-desk Device), [ADR 0005](adr/0005-shared-reliever-login.md) (Reliever Login); the rest are in [adr/](adr/). **Current work: §45 (`cr-29`).** What is merged and live: the table in §14.0.

---

## 1. Architecture

```
 Front-desk PC (browser)
        │  https://<app>.pages.dev
        ▼
 ┌──────────────────────────┐    service binding    ┌─────────────────────────┐
 │ UI  — Cloudflare Pages    │ ───────────────────▶ │ API — Cloudflare Worker  │
 │ React + Vite + TS         │   /api/* proxied by   │ Hono + Zod + Drizzle     │
 │ (Pages Function proxy)    │   a Pages Function    │ Cron Triggers            │
 └──────────────────────────┘                        │ send_email binding       │
                                                      └───────────┬─────────────┘
                                                                  ▼
                                                       ┌─────────────────────┐
                                                       │ DB — Cloudflare D1   │
                                                       │ (SQLite)             │
                                                       └─────────────────────┘
```

- **Language:** TypeScript everywhere; npm workspaces monorepo.
- **UI:** React 18, Vite, React Router, TanStack Query, Tailwind + shadcn/ui, desktop-first layout (stationary PC/notebook).
- **API:** Hono on Workers, Zod validation, Drizzle ORM (D1 driver).
- **DB:** D1; schema + SQL migrations + seed in `DB/`.
- **Auth:** Username + password (PBKDF2 via WebCrypto; Usernames since §33), HttpOnly session cookie, sessions stored in D1. Clock-in Screen uses per-person 4-digit PINs (hashed).
- **Time:** all business logic in Asia/Manila; money as integer centavos.
- **Same-origin:** UI calls `/api/*`; a Pages Function forwards to the Worker via service binding, so cookies are first-party.

## 2. Repository layout

```
massage-spa-system/
├── GLOSSARY.md
├── docs/
│   ├── IMPLEMENTATION_PLAN.md
│   └── adr/
├── package.json              # workspaces: UI, API, DB, packages/*; root scripts (dev, test, lint)
├── packages/
│   └── domain/               # PURE business rules, shared by API (and UI for previews)
│       ├── pricing.ts        # discount selection, promo eligibility
│       ├── commission.ts
│       ├── rotation.ts
│       ├── royalty.ts
│       ├── payroll/          # therapist.ts, receptionist.ts, deductions.ts, cash-advance.ts
│       └── business-day.ts
├── DB/
│   ├── schema/               # Drizzle table definitions
│   ├── migrations/           # generated SQL, applied by wrangler
│   ├── seed/                 # services, prices, promo, items, settings, Super Admin
│   └── wrangler.toml         # D1 binding (database_id)
├── API/
│   ├── src/
│   │   ├── index.ts          # Hono app, routes, cron handler
│   │   ├── auth/             # sessions, roles, permission guard
│   │   └── modules/          # users, staff, dtr, bookings, sales, vouchers, dayclose,
│   │                         # payroll, inventory, expenses, royalty, reports, settings
│   ├── test/                 # vitest + @cloudflare/vitest-pool-workers (real local D1)
│   └── wrangler.toml
├── UI/
│   ├── src/ (routes/, components/, api/)
│   ├── functions/api/[[path]].ts   # Pages Function proxy → API service binding
│   └── wrangler.toml
└── .github/workflows/
    ├── ci.yml  deploy-db.yml  deploy-api.yml  deploy-ui.yml  deploy-all.yml
```

`packages/domain` is the heart: every money rule lives there as pure functions with exhaustive unit tests, so the API is thin I/O around it.

## 3. Roles & permissions

*This section is the original design, kept up to date only where later work changed it outright; the dated sections (§14 on) say what was built.*

| Capability | Super Admin | Receptionist | Clock-in Screen (PIN) |
|---|---|---|---|
| Users, approvals, password resets | ✅ | — | — |
| Services, prices, promos, holidays, settings | ✅ | — | — |
| Bookings, Rotation, Rooms | ✅ | ✅ | — |
| Sales, payments, voucher sale/redemption | ✅ | ✅ | — |
| Complimentary Service | ✅ (reason required) | — | — |
| Cash-outs | ✅ | ✅ (recorded immediately) | — |
| Early Close | ✅ (can reject) | ✅ (reason required) | — |
| Day Close | ✅ (can reopen) | ✅ (must, before logout) | — |
| Therapist DTR | ✅ | ✅ corrections with reason | ✅ clock in/out |
| Receptionist DTR | ✅ corrections | — (cannot edit own) | ✅ clock in/out |
| Therapist Payroll | ✅ approve | ✅ generate, release | view own (read-only) |
| Therapist CA | ✅ (override cap) | ✅ within cap | view own balance |
| Receptionist Payroll & CA | ✅ | own Payslips once approved; takes own approved pay from Sales Cash (§53) | — |
| Discard, or Return to Storage | ✅ (confirms Returns; removes a Use) | ✅ (recorded immediately) | — |
| Purchase Orders | ✅ approve | ✅ request, receive (Stock-in) | — |
| Expenses, Royalty | ✅ | — | — |
| Reports | ✅ all | Daily sales, Payments, Guests per day, Services by time of day, Therapist Commission, Therapist Changes | — |
| Staff records, leaving, certificates, printouts | ✅ | — | — |
| Phonebook: Guests, Vendors & services, Government | ✅ (also delete, hide) | ✅ view, add, edit | — |
| Phonebook: active staff's address, number and Emergency Contact | ✅ | ✅ view, edit (never the name) | — |
| The Receptionist's leave | ✅ approve, decline, cancel, pay unused | ✅ file, withdraw own | — |
| Remove a Cash Handover not yet received | ✅ (with a reason once its day is closed) | ✅ while its day is open | — |

The Reliever Login (ADR 0005) has the Receptionist's column less Payroll, My Pay, leave, adding On-call Therapists and correcting staff contacts; it reads the whole Phonebook, and runs only Daily sales, Payments and Guests per day, for today, and Services by time of day for any dates (§47). It never sees the Vault Code.

Every mutation writes an **audit log** row (who, when, what, before/after, reason).

## 4. Data model (D1 tables)

*This section is the original design, kept up to date only where later work changed it outright; the dated sections (§14 on) say what was built.*

Money columns are `INTEGER` centavos. Every table has `id`, `created_at`, `created_by`.

**Identity**
- `users` — first_name, last_name, email (unique), username (unique, 0042), password_hash, role (`super_admin|receptionist`), status (`pending|active|rejected|disabled`), approved_by/at.
- `sessions` — user_id, token_hash, expires_at.
- `audit_log` — actor, entity, entity_id, action, before_json, after_json, reason.

**Staff**
- `staff` — name, type (`regular_therapist|lmt|on_call_therapist|receptionist`), pin_hash, daily_rate (receptionist), gov_sss/gov_phic/gov_pagibig (weekly fixed amounts), active.
  - Contact (0047): contact_number, emergency_name, emergency_relationship, emergency_number.
  - Leaving (0046, 0047): resigned_on (the last day worked), leave_reason (`resigned|terminated|other`), leave_note (private, never printed).
  - Leave (0048): leave_requests (staff_id, day, kind `paid|unpaid`, status `pending|approved|declined|cancelled`, reason, pay_week_start: the Payroll that pays it, filed and decided by/at, decision_note), leave_payouts (Unused Leave paid for a year, with its Adjustment).
  - Seed defaults: therapist 100.00 / 62.50 / 40.00; receptionist 212.50 / 105.63 / 50.00, daily rate 692.00, rest day Sunday.
- `commission_rates` — staff_type, normal_pct, holiday_pct, effective_from. (Regular 30/50, LMT 40/60; on-call uses their underlying type.)
- `dtr` — staff_id, business_day, clock_in, clock_out, source (`pin|correction`), corrected_by, reason.

**Calendar**
- `business_days` — date, opened_at, early_close_at, early_close_reason, early_close_status (`recorded|rejected`), closed_at, closed_by, reopened_by/at, expected_cash, counted_cash, expected_gcash, variance.
- `holidays` — date, name, type (`regular|special`), raises_commission (bool).

**Catalogue**
- `services` — code, name, duration_min, is_combo, is_foot_type (allowed in Flex Room recliner mode), voucher_eligible, active.
- `service_prices` — service_id, regular_price, effective_from.
- `rooms` — number (1–8), is_flex.
- `promos` — name, service_id, pct, start_time, end_time, valid_from, valid_to, weekdays (JSON list, 0 = Sunday; every day by default, §45), active. One row per Promo Run. (Seed: Happy Hours, Swedish 1hr, 10%, 14:00–17:59, until 2026-11-30.)
- `addons` — name, price. (Seed: Extra oil, 50.00.)

**Bookings & sales**
- `bookings` — one Guest receiving one Service: business_day, kind (`walk_in|scheduled`), status (`scheduled|waiting|in_service|done|cancelled|no_show`), guest_name/guest_phone (optional, kept on the booking — no separate guest list), service_id, duration_min (snapshot), scheduled_at, requested_therapist_id, therapist_id, room_id, flex_mode, portable_table, override_reason, notes, started_at, done_at, cancel_reason. Partial unique indexes allow only one in-service Booking per Room and per therapist.
- `sales` — booking_id, business_day, status (`paid|voided`), regular_price (snapshot), discount_type (`none|senior|pwd|promo|voucher|complimentary`), discount_ref (ID no. / promo_id / voucher_id), discount_bp, discount_amount, service_amount (after discount; what Royalty counts), addons_total, amount_due, foc_kind (`none|prepaid|real`), commission_bp and commission_amount (snapshots, on regular_price), is_holiday, booklet_invoice_no (optional), reason (Complimentary), void_reason. One `paid` sale per Booking.
- `sale_addons` — sale_id, addon_id, price.
- `payments` — sale_id, method (`cash|gcash`), amount, gcash_ref (required for gcash). `voucher_payments` is the same for a voucher_sale_id.
- `vouchers` — serial (unique), service_id, voucher_sale_id (null if imported), is_free (6th of bundle), status (`unused|redeemed|voided`), redeemed_sale_id, imported (bool, go-live).
- `voucher_sales` — buyer_name/phone (optional), service_id, qty_paid, qty_free, unit_price (snapshot), total, business_day, status (`paid|voided`).
- `cash_outs` — business_day, amount, purpose, category, recorded_by, for_day (the earlier day an On-call Difference was paid for, else null). (On-call therapist same-day pay is a Cash-out of category `on_call_commission`; a GCash Tip is category `gcash_tip`, source `sales`, with its reference in the purpose.)
- `on_call_differences` — staff_id, business_day, amount, updated_at. What corrections left owed to an On-call Therapist for a closed day (above 0) or overpaid (below 0).

**Payroll**
- Pay Weeks are not stored; a Payroll names its week by `week_start` (the Sunday).
- `payrolls` — week_start, staff_id (one per week), kind (`therapist|receptionist`), status (`draft|approved|released`), gross, gov_sss, gov_phic, gov_pagibig, ca_deduction, net, basic (receptionist, for 13th Month), breakdown_json (per-day lines), generated/approved/released by+at.
- `cash_advances` — staff_id, amount, business_day, against_week_start (therapists), cash_out_id (when paid from the drawer), override_by, note.
- `ca_ledger` — staff_id, entry (`opening|advance|repayment`), amount, cash_advance_id, payroll_id. (Balance = opening + advances − repayments.)
- `bonuses` — year, staff_id, kind (`year_end_bonus|thirteenth_month`), basis, bp, amount, paid_at.
- `pay_rules` — key/value settings for receptionist premiums (see §5.6), editable.

**Inventory**
- `vendors` — name, contact (numbers), contact_person, address, availability, notes, sells_items (offered for purchases), active. Also the Phonebook's Vendors & services.
- `items` — name, unit (`gal|liter|pack50|pack100|500g|1kg|1.5kg|roll|pc|…`), reorder_level, active.
- `purchase_orders` — vendor_id, status (`requested|approved|partially_received|received|cancelled`), requested_by, approved_by.
- `purchase_order_lines` — po_id, item_id, qty, expected_price.
- `stock_ins` — item_id, vendor_id, po_line_id (nullable), qty, unit_price, purchase_date, received_by.
- `stock_outs` — item_id, qty, taken_by_staff_id, recorded_by, date. A Consumable's Use is written when its Turnover is Received (§53).
- `stock_returns` — item_id, qty, reason, sent_on, then received_qty, received_at, received_by, receive_note once the Super Admin confirms it (§53).
- Derived: on-hand = Σin − Σout; last stock-out date = max(stock_outs.date); latest price = last stock_in.
- As built: `items.unit` is free text ("gal", "pack of 50", "500 g"); `stock_ins.kind` is `purchase|opening` (opening = go-live count, no vendor/price); `stock_outs` has an optional note. Quantities are whole units.

**Phonebook**
- `agencies` — name, purpose, contact_person, address, phones, availability, notes, emergency (listed first), checked_on/by. Guests, Vendors and Staff are read from their own tables; `guests` has an address (0047).

**Expenses & royalty**
- `expense_categories` — laundry, petty cash, rice allowance, bookkeeping, electricity, BIR (2551Q, FS), business permit, supplies & tools, phone load, AC cleaning, other.
- `expenses` — category_id, amount, date, description, status (`pending|confirmed`), recurring_expense_id + recurring_month (one draft per month), royalty_month.
- `recurring_expenses` — category_id, amount, day_of_month, description. (Seed: Bookkeeping 1,250.00 monthly.)
- `royalty_statements` — month (YYYY-MM, key), month_start, month_end, service_sales, voucher_sales, gross_sales, bp, amount, status (`draft|confirmed`). Its Expense points back via `expenses.royalty_month`.

## 5. Core business rules (all in `packages/domain`, all unit-tested)

### 5.1 Rotation
- Rotation = clocked-in therapists for the Business Day, ordered by `clock_in`. An LMT goes first until their first finished Service, requested or not (§17, 15.2; §50).
- Next un-requested Guest → first therapist in Rotation who is free (not `in_service`) and whose Service would end by 30 minutes before any reservation naming them.
- On **Done**, that therapist moves to the back.
- A Requested Therapist serves the Guest out of turn and, since §50, goes to the back once done like anyone else.
- Receptionist may override the suggestion; override requires a reason and is audited.

### 5.2 Room assignment
- Capacity = 8 Rooms, one Guest each. Never double-book a Room for overlapping times.
- Room 8 (Flex) is set per Booking: `floor` (any Service) or `recliner` (only `is_foot_type` Services: Foot Massage, Foot Scrub, C6, Back Massage 30 min).
- Combos occupy one Room for the full duration. Portable Table is a flag only.

### 5.3 Pricing & discounts
1. `regular_price` = Service price effective on the Business Day (snapshot on sale).
2. Candidate discounts: Statutory (20%, requires ID number, Senior or PWD) and any active Promo matching service + start time + date + day of the week.
3. Apply **only the largest** single discount. Voucher Redemption and Complimentary Service set `amount_due = 0` and exclude other discounts.
4. Add-ons were retired in Phase 15. Top-ups are added to the price (§17, 15.3).
5. Payment after Done; Cash/GCash split allowed; GCash ref required; total paid must equal amount due.

### 5.4 Commission
- `commission = (regular_price − owner's set-aside) × rate`, where rate = staff type's normal or holiday % (holiday if the Business Day is a Holiday with `raises_commission`).
- Applies to every Service performed, including Prepaid and Real FOCs; based on the current Regular Price at redemption for Vouchers.
- On-call therapists: same rule, paid at Day Close via Cash-out; no Government Deductions, no CA.

### 5.5 Vouchers & FOC
- Sold singly or as Bundle (5 paid + 1 free, same Service) at the Regular Price on sale day. Serial per voucher, no expiry.
- Redemption only for the exact Service; marks serial `redeemed` (single use). No upgrades.
- FOC classification: Redemption of paid voucher → `prepaid`; free 6th voucher or Complimentary Service → `real`.
- Every 5 bought in one sale earn 1 free (10 → 2 free); no separate bundle toggle.
- Serials are `<service code>-<6 chars>` without look-alike characters (0/O, 1/I/L), e.g. `SWE-7K3M9P`; typed back case- and space-insensitively.
- A voucher pays only for the Service; Add-ons on top are still paid. Commission is earned on the Regular Price on the day redeemed.
- Single use is enforced in the database (one paid sale per serial). Voiding that checkout makes the voucher usable again.
- A voucher sale can be cancelled (with a reason) while its day is open and none of its vouchers is used; its vouchers become `voided`.
- Voucher sale payments go into the same drawer and count at Day Close.
- Go-live import (Super Admin only) takes the printed serials of paper vouchers with no sale record, so they are not counted as sales again.

### 5.6 Royalty
- Monthly (calendar month start–end): Σ(payments for Services, after discounts, excluding add-on amounts) + Σ(voucher sales by sale day). Excludes Redemptions and Real FOCs.
- Royalty = 3% → draft statement + pending expense created by monthly cron; Super Admin confirms.
- As built: Σ `sales.service_amount` of paid sales (Redemptions and Real FOCs are 0 there) + Σ paid `voucher_sales.total`, by Business Day. Rate defaults to the last statement's (3% at first) and can be changed per draft. A draft is recomputable until marked paid; its pending Expense follows it.
- A daily Worker cron (01:00 Manila) drafts the month's recurring Expenses and, once a month has ended, its Royalty statement. Both are idempotent; the Expenses screen can also run them on demand.

### 5.6a Expenses
- Categories seeded from the owner's list (+ Royalty, Other); the Super Admin can add or hide them. Bookkeeping ₱1,250 is seeded as a monthly expense on the 1st.
- Recurring expenses are drafted as `pending`; the amount can be edited (varying bills) and then confirmed when paid. Only confirmed ones count in the month's total.
- A month's spending = recorded Expenses + drawer Cash-outs (petty cash, supplies, food, transport, other) + inventory purchases (Stock-ins × price). On-call pay and Cash Advances are Payroll, not spending.
- Inventory purchases and deliveries can be marked "paid from the drawer": that makes a `supplies` Cash-out on today's Business Day (so Day Close expects it gone) linked to the Stock-in, and spending counts it once, as the purchase. Such a Cash-out can't be removed on its own.
- Expenses, Royalty and their settings are Super Admin only.

### 5.7 Payroll — Therapists
- Pay Week Sun–Sat; generated after the week ends, released the following Wed–Fri.
- Gross = Σ commission in Pay Week.
- Government Deductions = fixed weekly amounts if the therapist worked ≥1 day that week, else 0.
- CA deduction = Σ CAs taken against this pay week.
- **CA cap** when taking a CA: unreleased net pay of the last completed Pay Week − CAs already taken against it. Blocked above cap unless Super Admin overrides.
- Year-end Bonus (December): Σ commission Jan–Dec × % entered by Super Admin.
- "Worked" = clocked in or served a Guest that week. On-call Therapists have no weekly Payroll.
- A CA counts against last week while that week's Payroll is still a draft (or not generated); once it is approved, against the current week, capped at what has been earned so far this week. A CA taken while a draft exists updates the draft at once.
- Net pay can be negative (e.g. a week with one guest still withholds Government Deductions); the screen flags it.
- CAs default to coming out of the cash drawer: they are recorded as a `cash_advance` Cash-out on today's Business Day and count at Day Close. A CA can be removed (mistakes) while its day is open and its Payroll unapproved.
- Flow: generate (Receptionist or Super Admin, only after the week ends and every day in it is closed) → approve (Super Admin) → mark paid/release (Receptionist or Super Admin). Drafts can be recomputed any time; an approved Payroll can go back to draft with a reason.
- Payslip is a printable page (browser Print → PDF), not a server-made PDF.
- Clock-in Screen shows a Therapist their Commission so far this Pay Week (On-call: today) after punching in or out.

### 5.8 Payroll — Receptionist
- Shift 14:00–23:00, 1 hr unpaid meal break → 8 paid hrs; hourly = daily ÷ 8 (692 → 86.50); per-minute = hourly ÷ 60.
- Late = minutes after 14:00; Undertime = minutes before 23:00 (or before Early Close time if an Early Close is `recorded` and not rejected).
- Overtime = minutes after 23:00, automatically paid at OT premium (no approval).
- Premiums — editable defaults in `pay_rules` (DOLE):

  | Day type | Worked rate | OT rate |
  |---|---|---|
  | Ordinary day | 100% | 125% |
  | Rest Day (Sunday) | 130% | 169% |
  | Special day | 130% | 169% |
  | Special day on Rest Day | 150% | 195% |
  | Regular holiday | 200% | 260% |
  | Regular holiday on Rest Day | 260% | 338% |
  | Regular holiday, not worked | 100% (paid) | — |

- Government Deductions 212.50 / 105.63 / 50.00 weekly.
- CA: running balance (opening balance 4,000.00 at go-live); no cap; repayment amount chosen per Payroll, defaulting to last week's; warning when balance > one week's gross.
- 13th Month Pay (December) = Σ basic pay earned Jan–Dec ÷ 12.
- Pay per minute = daily rate ÷ 480. Late, leaving early, and gaps between punches longer than the meal break come off the 480 minutes; the day's premium applies to what is left. Overtime is every minute after 23:00 (past midnight too) at the day's OT rate.
- Unworked Regular Holiday pays 100% only when it is not her Rest Day. Unworked Special Holidays and ordinary days pay nothing.
- Basic pay (for 13th Month) = daily rate for paid minutes at 100%, excluding premiums, Overtime and unworked holiday pay. Counted by day, so a week across New Year splits correctly. Only approved/released Payrolls count.
- Generating is refused while any of her DTR entries in the week has no clock-out.
- Only the Super Admin sees, prepares and pays the Receptionist's Payroll and CAs. Receptionist CA repayment can't exceed the balance; the screen warns when the balance is more than a week's gross.

### 5.8a Inventory
- Seeded with the owner's list (16 Items, including both pack sizes of tea lights and Epsom salt, and small/medium trash bags); reorder level 1 unit each (tissue: 6 rolls). All editable.
- Low = Storage at or below the reorder level (0 = never warns), for every Item Kind (§53). Before the opening count, everything shows as low.
- Consumables count as used once Received; there is no Use button (§53). Discard, or Return to Storage (not for Consumables): refused above on hand; recorded on today's Business Day with a reason. Removable the same day (Super Admin: any day).
- Purchase Order: Receptionist or Super Admin requests (one line per Item, expected price optional) → Super Admin approves → received in one or more deliveries, each line at the price actually paid; a delivery can't exceed what is still to come. The requester can withdraw a request; the Super Admin can reject, cancel, or stop waiting for the rest of a partial delivery.
- Purchases without an order (e.g. from the market) are recorded directly as a Stock-in with vendor, price and date.
- Opening count (Super Admin): one quantity per Item; entering an Item again replaces its count.
- Purchases are not yet Expenses; that link comes with Phase 9.

### 5.8b Reports
- Every report is one table for a date range (max one year) by Business Day, with a totals row, a short note, and Excel/CSV download of exactly that table. Charts: daily Services-paid bars, commission/spending ranked bars, and a Service × start-hour heatmap.
- FOC report groups: Senior, PWD, Promo, Voucher paid (Prepaid FOC), Voucher free 5+1 (Real FOC), Complimentary (Real FOC), with what the shop covered and the commission still paid.
- "Requested" in Sales per therapist counts Guests who asked for that therapist and were served by them.
- Receptionist: Daily sales and Guests per day, for today only. (Since widened: §17 and §47.)

### 5.8c Go-live
- `scripts/go-live-setup.sh` walks the owner through Cloudflare + GitHub setup (account, wrangler login, D1 create, token, secrets, Deploy all, production Super Admin).
- The **Go-live** screen (Super Admin) checks readiness from live data: staff and PINs, receptionist rate and login, prices, holidays, stock count; paper vouchers and CA balances are "if needed". It names the next Sunday to start on, so the first Pay Week is whole.
- **Paper backup** (Receptionist and Super Admin) prints an A4 landscape log: guests (start/done, service code, therapist, requested, room, discount/ID/serial, oil, paid, cash/GCash ref, "entered" tick), staff in/out in arrival order, Cash-outs, counted cash, and the price list by code. Paper lines are entered in the system once it is back, before that day's Day Close. Entering a day that was never opened online (a whole day offline) is not supported yet.

### 5.9 Business Day & Day Close
- Business Day starts at first open (14:00) and ends at Day Close, regardless of midnight. Until Day Close exists, activity before 06:00 Manila counts toward the previous day.
- Day Close shows expected Cash (cash payments − Cash-outs) and expected GCash; receptionist enters counted cash; variance stored. Day becomes read-only.
- Logout blocked while a Business Day is open. If the browser closes, the next login sees "Business Day of ___ not closed" and new sales are blocked until it's closed.
- Only Super Admin can reopen.
- A Business Day record opens with the day's first walk-in, service start, sale, Cash-out or Early Close. Scheduling a future Booking opens nothing.
- Day Close is refused until every Booking of the day is finished and checked out; unarrived Bookings must be marked no-show or cancelled.
- On-call Therapists' unpaid Commission for the day is paid at Day Close as automatic `on_call_commission` Cash-outs, already deducted from expected cash.
- A mistaken checkout is voided (with reason, audited), never deleted, and can be redone while the day is open. Cash-outs can be removed while the day is open.
- The Super Admin may log out with a day open; the Receptionist may not.

## 6. API surface (REST, `/api/v1`)

*This section is the original design, kept up to date only where later work changed it outright; the dated sections (§14 on) say what was built.*

| Module | Key endpoints |
|---|---|
| auth | `POST /auth/signup`, `POST /auth/login`, `POST /auth/logout` (409 if day open), `GET /auth/me` |
| users | `GET /users?status=pending`, `POST /users/:id/approve {role}`, `POST /users/:id/reject`, `POST /users/:id/reset-password` |
| clock | `POST /clock/identify {pin}`, `POST /clock/in`, `POST /clock/out`, `GET /clock/me/earnings` |
| staff, dtr | CRUD staff, set PIN, `POST /settings/staff/:id/{leave,reactivate,role,merge}`; `GET /dtr?day=`, `POST /dtr/:id/correct {reason}` |
| rotation | `GET /rotation` (ordered, with status), `GET /rotation/suggest?serviceId=&at=` |
| bookings | CRUD; `POST /bookings/:id/start`, `/done`, `/cancel`, `/no-show`; `GET /rooms/availability?at=&serviceId=` |
| sales | `POST /sales/quote` (returns best discount), `POST /sales` (with payments), `GET /sales?day=` |
| vouchers | `POST /voucher-sales`, `GET /vouchers/:serial`, `POST /vouchers/import` |
| comp | `POST /sales/complimentary {reason}` (super admin) |
| day | `POST /days/open`, `POST /days/early-close {reason}`, `POST /days/close {countedCash}`, `POST /days/:id/reopen`, `POST /days/:id/reject-early-close` |
| cash-outs | CRUD (same day only), `gcash_tip` included |
| cash | `POST /cash/handovers/:id/receive`, `POST /cash/handovers/:id/remove {reason}` (Super Admin, closed days too) |
| payroll | `GET /payroll/weeks/:start`, `POST /payroll/weeks/:start/generate {kind}`, `GET /payrolls/:id`, `PUT /payrolls/:id/ca-repayment`, `POST /payrolls/:id/{approve,unapprove,release}`, `POST /payroll-releases/:id/{not-from-shop,remove}`; own pay: `GET /me/pay`, `GET /me/payslips/:id`, `POST /me/payslips/:id/take {amount, password}`, `DELETE /me/pay-releases/:id`; `GET /cash-advances/balances`, `GET /cash-advances?staffId=`, `POST /cash-advances`, `DELETE /cash-advances/:id`, `PUT /cash-advances/opening` |
| leave | `GET/POST /me/leave {day, kind, reason}`, `POST /me/leave/:id/withdraw`; Super Admin: `GET /leave`, `POST /leave/:id/{approve,decline,cancel}`, `POST /leave/payouts {staffId, year}`, `DELETE /leave/payouts/:id` |
| bonuses | `GET /bonuses?year=`, `POST /bonuses/year-end {year, bp}`, `POST /bonuses/thirteenth-month {year}`, `POST /bonuses/:id/paid`, `GET /bonuses/years`, `GET /bonuses/breakdown?year=`; `GET /deferred-deductions`, `GET /deferred-deductions/years/:year` |
| inventory | items, vendors, `POST /inventory/stock-outs` (discard), `GET/POST /inventory/returns`, `POST /inventory/returns/:id/receive`, `DELETE /inventory/returns/:id`, purchase orders (request/approve/receive → stock-in), `GET /inventory/on-hand` |
| phonebook | `GET /phonebook/staff`, `PATCH /phonebook/staff/:id` (contacts only); CRUD `/phonebook/vendors` and `POST …/:id/hidden`; CRUD `/phonebook/agencies` and `POST …/:id/checked`; Guests through `/guests` (`DELETE /guests/:id` when nothing points to it) |
| expenses | CRUD, recurring templates, confirm pending |
| royalty | `GET /royalty?month=`, `POST /royalty/:id/confirm` |
| reports | `GET /reports/{daily-sales|payments|therapist-sales|therapist-detail|therapist-changes|guests|service-times|foc|promo-results|payroll|payroll-payments|bonuses|minimum-wage|inventory|expenses}?from=&to=` → one table (typed columns, rows, totals; `minimum-wage` adds key figures and an explanation). Excel/CSV are made in the browser from that table (keeps the Worker light); Royalty lives on the Expenses screen. |
| settings | services & prices, promos, holidays, commission rates, pay rules, rooms |

**Cron Trigger** — one daily `0 22 * * *` (06:00 Manila, after even late closings):
- Flag any Business Day still open.
- If today (Manila) is the 1st: create this month's recurring expenses and the previous month's royalty draft.

## 7. UI screens

*This section is the original design, kept up to date only where later work changed it outright; the dated sections (§14 on) say what was built.*

Desktop-first, large touch-friendly buttons; one sidebar nav filtered by role.

1. **Login / Create New User** (first name, last name, email, password → "pending approval").
2. **Front Desk board** (receptionist home): Rotation column, 8 Room tiles (free / in service with countdown), today's queue + scheduled bookings, big "New Walk-in" and "New Booking".
3. **New Booking**: guest (optional name/phone), service, requested therapist (optional), time; system suggests therapist + room; Flex Room mode toggle; portable table checkbox.
4. **Checkout**: price breakdown, discount picker (Senior/PWD + ID, auto-promo, voucher serial lookup), add-ons, split Cash/GCash with ref, booklet invoice no.
5. **Sell Vouchers**: service, qty, bundle toggle → prints serials.
6. **Cash-outs**, **Early Close**, **Day Close** (blocking modal on logout attempt).
7. **Clock-in Screen** (full-screen on the logged-in front-desk PC): tap your name → 4-digit PIN → clock in/out; 5 wrong PINs lock that PIN for 5 minutes. Therapists' own earnings view arrives with Payroll (Phase 7).
8. **DTR** (corrections with reason).
9. **Payroll**: pick Pay Week → generate → review → approve (admin) → release → payslips; CA entry with live cap.
10. **Inventory**: on-hand list with Low badges for Storage, Discard, Return, Purchase Order request/receive, item history (vendor, price, dates, last stock-out).
11. **Admin**: Pending Users, Users, Services & Prices, Promos, Holidays, Commission rates, Pay rules, Rooms, Staff (PINs, deductions), Expenses, Recurring expenses, Royalty, Complimentary Service.
12. **Reports**: date-range picker, tables + simple charts, Excel/CSV export; Bonuses picks a year, and Minimum wage what-if and Promo results explain their figures in words. Payroll, Bonuses, the what-if, Discounts & FOCs and Expenses show in Finance (§47, §53), Promo results in Settings → Promos. Below 1280px a dropdown picks the report.
13. **Phonebook**: tabs for Staff (opens first), Guests, Vendors & services and Government, with a search box.
14. **Help**: step-by-step guides for the signed-in role, by topic.

## 8. CI/CD (GitHub Actions)

Secrets: `CLOUDFLARE_API_TOKEN` (Workers, Pages, D1 edit), `CLOUDFLARE_ACCOUNT_ID`. All deploys use `cloudflare/wrangler-action@v3`.

| Workflow | Trigger | Steps |
|---|---|---|
| `ci.yml` | PR + push to `main` | install → typecheck → lint → unit tests (`packages/domain`) → API tests (local D1, migrations applied) → UI build |
| `deploy-db.yml` | push to `main` touching `DB/migrations/**`; `workflow_dispatch` | `wrangler d1 migrations apply <db> --remote` (D1 Time Travel gives 30-day point-in-time restore on free tier) |
| `deploy-api.yml` | push to `main` touching `API/**` or `packages/**`; `workflow_dispatch` | test → `wrangler deploy` |
| `deploy-ui.yml` | push to `main` touching `UI/**` or `packages/**`; `workflow_dispatch` | build → `wrangler pages deploy UI/dist --project-name=<app>` |
| `deploy-all.yml` | `workflow_dispatch` | calls the three above in order DB → API → UI (`workflow_call`) |

Rules: migrations are additive/backwards-compatible so DB can deploy before API; deploys only run after `ci.yml` passes; a `concurrency` group prevents overlapping deploys.

## 9. Local development

```bash
npm install
npm run db:migrate:local   # wrangler d1 migrations apply --local
npm run db:seed:local      # services, prices, promo, rooms, items, settings, Super Admin
npm run dev                # API (wrangler dev :8787) + UI (vite :5173, /api proxied)
```

- Approval emails print to the console locally.
- `npm test` runs domain + API tests against a real local D1.

## 10. Build phases

Each phase ends deployed to production and usable.

| # | Phase | Delivers | Done when |
|---|---|---|---|
| 0 | **Foundation** | Monorepo, `UI/` `API/` `DB/`, Drizzle, CI + 4 deploy workflows, `npm run dev`, Cloudflare projects created | Hello-world UI calls API, which reads D1, deployed by GitHub Actions |
| 1 | **Auth & users** | Sign-up, pending approval, login, sessions, roles, permission guard, admin password reset, audit log, approval email notifier | Receptionist signs up, Super Admin approves from the Pending Users screen, the receptionist logs in with limited menus |
| 2 | **Catalogue & settings** | Services/prices (effective dates), promos, holidays, rooms, staff (+PINs, deductions), commission rates, pay rules; seed data | Full price list and Happy Hours visible and editable |
| 3 | **Clock-in & Rotation** | Clock-in Screen, DTR, corrections, Rotation engine | Arrival order drives rotation; requested and Done rules pass tests |
| 4 | **Bookings & Rooms** | Walk-in/scheduled, therapist + room suggestion, Flex Room, Start/Done | A full shift's bookings run on the Front Desk board without double-booking |
| 5 | **Sales & Day Close** | Checkout, discounts, add-ons, split payments, Complimentary, Cash-outs, Early Close, Day Close, logout guard, on-call same-day pay | A Business Day can be run end-to-end and closed with variance |
| 6 | **Vouchers** | Sell single/bundle, serials, redemption, FOC classification, go-live import | 5+1 bundle produces 6 serials; the 6th redeems as a Real FOC |
| 7 | **Payroll** | Therapist + receptionist payroll, CA (cap + ledger), approve/release, payslip PDF, Year-end Bonus, 13th Month | A sample week matches a hand-computed spreadsheet to the centavo |
| 8 | **Inventory** | Items, vendors, POs, Stock-in/out, on-hand, low-stock, opening count import | Receptionist requests PO → admin approves → receive → on-hand updates |
| 9 | **Expenses & Royalty** | Expenses, categories, recurring templates, monthly cron, royalty statement | Month-end produces royalty draft matching the defined gross |
| 10 | **Reports** | All reports + Excel/CSV export | Owner can answer: sales per therapist, guests/day, service × time-of-day, FOC breakdown |
| 11 | **Go-live** | Import unused vouchers, CA balances, inventory count; start on a Sunday; paper-fallback sheet | First full Pay Week is run in the system |

Suggested order is linear; phases 8–9 can run in parallel with 6–7.

## 11. Testing strategy

- **Domain (most important):** table-driven unit tests for discount selection, promo window edges (13:59 / 14:00 / 17:59 / 18:00, 2026-11-30 vs 12-01), commission on holidays/FOCs, rotation sequences, royalty inclusion/exclusion, every receptionist premium row, CA cap, 13th month.
- **API:** vitest in the Workers pool against local D1 — permission matrix (receptionist gets 403 on admin routes), Day Close lock, logout guard, voucher single-use.
- **Golden payroll test:** one real past week re-computed and compared with the manual payroll.
- **UI:** smoke tests with Playwright for the walk-in → checkout → Day Close path.

## 12. One-time setup (owner steps)

1. Create Cloudflare account (free); create D1 database, Worker, Pages project.
2. Create API token; add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` to the GitHub repo secrets.
3. (Optional, ~₱600/yr) add a domain to Cloudflare and enable Email Routing; verify `<superadmin_email>` as a destination → approval emails start working.
4. Set the Super Admin password on first deploy (seed creates the account with a one-time setup link printed in the deploy log).

## 13. Open items (flagged, not decided)

- **Night shift differential:** DOLE requires +10% for work between 10:00pm and 6:00am. The receptionist's 10–11pm hour (and any OT) would qualify. Not yet in the rules — confirm whether to add it as a `pay_rules` entry.
- **Domain for approval email** (see §12.3): without it, approvals work in-app only.
- **Happy Hours ended 2026-11-30** (confirmed by the owner 2026-12-19). To run it again, press Run again under Settings → Promos (§45): the old run keeps its own dates and results.

## 14. Status and handoff (as of 2026-11-08)

### 14.0 Pick up here

**Status on 2026-12-31.** Everything up to §57 (`cr-38`, migration `0056`) is merged and deployed. `cr-39` (§58, no migration) is built, not merged; the next migration is `0057`. This table is the one place to look for what is live: update it on the next branch after each merge. A pull request merged by rebase gets new commit ids, so the ids here are those on `main`.

| Branch | Section | On `main` at | Migrations | Deployed |
|---|---|---|---|---|
| `cr-1` | §14 | Phase 12 | `0012`–`0017` | yes |
| `cr-2`, `cr-3` | §15, §16 | `5f0dca4` | up to `0028` | yes |
| `cr-4` | §17 | `aa727eb` | `0029`–`0032` | yes |
| `cr-5` | §18 | `3bfab98` | `0033`–`0034` | yes |
| `cr-6` | §18 (16.9), §19 | `6589b83` | `0035` | yes |
| `cr-7` | §20 | `e30f9c4` | none | yes |
| `cr-8` | §21–§25 | `f9fa078` | `0036` | yes |
| `cr-9` | §26 | `e41a922` | `0037` | yes |
| `cr-10` | §27, items 1–6 | `f9f1fea` | none | yes |
| `cr-11` | §27, item 7 | `cbd56fb` | none | yes |
| `cr-12` | §28 | `ba584a9` | none | yes |
| `cr-13` | §29 | `f70fca7` | none | yes |
| `cr-14` | §30 | `2f420cc` | none | yes |
| `cr-15` | §31 | `8f093c2` | none | yes |
| `cr-16` | §32 | `525f5a6` | `0038` | yes |
| `cr-17` | §33 | `3ff8902` | `0039`–`0042` | yes |
| `cr-18` | §34 | `afa1a1c` | none | yes |
| `cr-19` | §35 | `4cc5ced` | `0043` | yes |
| `cr-20` | §36 | `71db704` | none | yes |
| `cr-21` | §37 | `cb0c89d` | `0044` | yes |
| `cr-22` | §38 | `d580fe3` | `0045` | yes |
| `cr-23` | §39 | `1695ceb` | none | yes |
| `cr-24` | §40 | `f74e529` | `0046` | yes |
| `cr-25` | §41 | `99303ec` | `0047` | yes |
| `cr-26` | §42 | `b9513f6` | `0048`–`0049` | yes |
| `cr-27` | §43 | `4985e11` | none | yes (2026-12-18) |
| `cr-28` | §44 | `428c29f` | none | yes (2026-12-19) |
| `cr-30` | §46 | `6652ad1` | `0050` | yes (2026-12-19) |
| `cr-29` | §45 | `3687382` | `0051` | yes (2026-12-19) |
| `cr-31` | §47 | `3002717` | `0052` | yes (2026-12-19) |
| `cr-32` | §48 | `bcbbf22` | none | yes (2026-12-19) |
| `cr-33` | §49, §50, §51 | `a4ed6e6` | `0053` | yes (2026-12-22) |
| `cr-34` | §52 | `32d57c7` | none | yes (2026-12-22) |
| `cr-35` | §53 | `c448310` | `0054` | yes (2026-12-22) |
| `cr-36` | §54, §55 | `7ffb1f7` | none | yes (2026-12-23) |
| `cr-37` | §56 | `be87dc1` | `0055` | yes (2026-12-24) |
| `cr-38` | §57 | `8c4977c` | `0056` | yes (confirmed 2026-12-31) |
| `cr-39` | §58 | not merged | none | no |

**Still to do, by date:**

- Done by the owner, 2026-12-23: checked the date boxes on an iPad and an iPhone, went through the Low levels under Items & vendors (§53), and checked Payroll payments on production (§55).
- Read Finance → Minimum wage what-if (under Reports before `cr-31`) on production with This year chosen: a single month with the year-end bonuses in it is not typical.
- Owner, now that `cr-37` is live: go through Guests → Possible duplicates (§56).
- January 2027, waiting for December's last payroll to be approved and released: recompute the 2026 13th Month Pay, and add 2026's Unused Leave to the payroll (§42).
- Not decided: the open items in §13.

**The notes below are from November 2026 and kept for history:**

- **Phase 12 is done and waiting to be merged.** It is on branch `cr-1` (pushed), in [PR #1](https://github.com/joseph-roxas/massage-spa-system/pull/1) to `main`.
  - The PR has 9 commits: docs `607562c`, slices 12.1–12.7 ending `c9788df`, then the Day Close fix `d0d4f7a` (§14.2, "Fix after 12.7").
  - The PR description is written; it still says 95 API tests, but there are now 96, and it doesn't mention the Day Close fix yet.
  - CI "verify" was running on `d0d4f7a` when the session ended (2026-11-05). This session can't link the PR, so check the PR's Checks tab. One voucher API test failed once on a busy machine and passed on every rerun; if that is the only failure, rerun the check first.
- **Next steps, in order:**
  1. CI green on PR #1, then merge `cr-1` into `main`.
  2. Finish go-live (§14.1): `scripts/go-live-setup.sh` from stage 5. Deploying runs migrations 0012–0017 in order; they rewrite data (see the PR's Merge Danger).
  3. Owner's to-dos once Phase 12 is live (Needs attention lists most): mark 2026-Q3 2551Q filed on `/finance` if done; enter the opening Sales Cash count on `/cash`; do the voucher card count and storage counts; set staff salary bases and government ID numbers.
  4. In the deployed app, the Business Day of Wed 2026-11-04 was left open with a guest not checked out. After the fix is deployed, open "Close it now", check the guest out from the dialog, then close the day.
- **Local data:** the local database (`.wrangler-state`) has Business Day 2026-11-03 still open, with every guest checked out; it can be closed whenever.

### 14.1 Where things stand

- **Phases 0–11 are built, tested and pushed to `main`.** The last commit is `96cb501`, a fix to the setup wizard.
  - Phase commits: 6 `9f7a17a..b653fe2`, 7 `53bc912`, 8 `192d733`, 9 `3bd9cdc`, 10 `a010a7f`, 11 `6d2c886`.
- **Production go-live is in progress, run by the owner.** The owner is working through `scripts/go-live-setup.sh` (9 stages) and was last at stage 5, creating the Cloudflare API token.
  - The token is the "Edit Cloudflare Workers" template plus `Account · D1 · Edit`. Its Zone Resources are `Include · All zones from an account`.
  - After stage 5 come the GitHub secrets, the "Deploy all" workflow, the Super Admin login, and then the in-app Go-live checklist (`/admin/go-live`).
  - On Windows, run the wizard with Git Bash: `& "C:\Program Files\Git\bin\bash.exe" scripts/go-live-setup.sh`. Plain `bash` in PowerShell is WSL, which has no Node.
  - `.deploy.env` (gitignored) holds the account id and the D1 database id.
- **Local test login:** `claude-test@spa.localhost`. Its password is in `.wrangler-state/test-login.txt` (gitignored, local only).
- **Conventions:**
  - Money is integer centavos; percentages are basis points.
  - Capabilities live in `packages/domain/src/permissions.ts`.
  - `auditInsert` goes inside `db.batch`, and a batch must not start with a spread.
  - D1 allows at most 100 bound parameters per query.
  - Every migration ends by updating `app_meta.schema_version`. The next migration is `0018_*` (0012–0017 are on `cr-1`).

### 14.2 Phase 12: owner's change requests after testing (built on `cr-1`, merged)

All seven slices are built on branch `cr-1`, one commit each (12.1–12.7), with migrations 0012–0017; each slice ends with an **As built** note where it differs from the plan. Every decision here was confirmed with the owner on 2026-11-04 (three grilling rounds); the vocabulary is in `GLOSSARY.md` and the Day Close change in ADR 0003. Build on branch `cr-1`, one commit per slice, in this order.

**12.1 Cash-out categories and the checkout Discount dropdown**

1. **Cash-out form** offers only **Petty cash** (paid from the Petty Cash Fund) and **Laundry** (paid from Sales Cash). Cash Advance and On-call pay stay as they are.
   - Keep `supplies`, `food`, `transport`, `other` in `CASH_OUT_CATEGORIES` for history and reports; just drop them from the form.
   - Add `source` (`sales` | `petty`) to `cash_outs`. Migration: `petty_cash` rows → `petty`, the rest → `sales`. (Built in `0012_cash_out_source`; Day Close still subtracts every Cash-out until 12.3 starts using `source`.)
   - Petty cash and Laundry Cash-outs feed the Expenses month view as today.
   - Files: `DB/schema/days.ts`, `newCashOut` in `API/src/modules/days.ts`, `UI/src/lib/sales.ts`, `UI/src/pages/front-desk/DayDialogs.tsx`, `CASH_OUT_LABELS` in `API/src/modules/reports.ts`.
2. **One Discount dropdown** in `CheckoutDialog.tsx` replaces the radio buttons: No discount · each active Promo ("Happy Hours (10%)") · Senior Citizen (20%) · PWD (20%) · Voucher · Complimentary (Real FOC, Super Admin only).
   - Default pick: the best Promo that applies, so a running Promo is visible.
   - Promos that don't apply are listed disabled with the reason (wrong Service, outside 2–6pm start, past end date). Add `promoProblem()` beside `promoApplies()` in `packages/domain/src/catalogue.ts`.
   - `POST /sales/quote` takes an explicit `promoId` or `none` and returns the active Promos with applies/why-not.
   - Why the owner couldn't see Happy Hours: it applies only to Swedish (1hr) starting 2–6pm, and the old "Promo if any" option applied it silently.

**12.2 Vouchers: serials, endorsements, sales history, last-used free rule**

1. **Voucher Serial format** is `NTL-SM-0271`: branch code, Service voucher code, 4-digit counter.
   - Built as one per-Service field `voucherPrefix` holding branch + Service code (`NTL-AM`, `NTL-SM`, `NTL-VM`, `NTL-TB`, seeded by migration 0013), separate from `services.code`; no separate branch setting.
   - `normalizeSerial()` accepts `NTLSM0271`, `ntl-sm 0271`, etc., and checkout searches serials as you type.
   - Retire `newSerial()` random generation; nobody generates serials in the app.
2. **Voucher Endorsement**: the Super Admin records Service + counter range (e.g. SM 0271–0320, date). It appears on the Receptionist's For Receiving list (shared with Turnovers, 12.4); receiving creates the serials as `in_shop`.
   - Voucher statuses are `in_shop` → `unused` (sold) → `redeemed`, plus `voided` (damaged/lost card, Super Admin only). Cancelling a voucher sale puts its cards back `in_shop`.
   - Until 12.4 builds the shared For Receiving list, pending Endorsements show at the top of `VouchersPage`.
3. **Sell dialog** (`SellVouchersDialog.tsx`): the Receptionist picks **each** serial from a dropdown of received, unsold serials for that Service; no auto-fill, no generate. Buyer name required, phone optional. API checks every serial is `in_shop` and for the right Service.
4. **Voucher sales history** on `VouchersPage`: filter by date range, buyer or serial. Each Bundle row shows date sold, buyer, phone, each serial, how many used and when each was used. Also an "In shop" count per Service.
5. **Free = last redeemed.** At redemption, count the Bundle's already-redeemed Vouchers; it is a Real FOC when that count ≥ `qtyPaid` (in 10+2, the 11th and 12th). Migration: `UPDATE vouchers SET is_free = 0 WHERE voucher_sale_id IS NOT NULL`. Imported paper vouchers keep `isFree`. Update `price()` in `API/src/modules/sales.ts`, the "Free" badges and domain tests.
6. **Checkout with a serial** shows its Bundle: buyer, date bought, "3 of 6 used" with each use date, and whether this Redemption will be the Real FOC.
7. **Go-live** (replaces the "paper vouchers" step): per Service code, the owner enters the serials currently in the shop unsold, and the sold-but-unused ones with buyer/date if known, marking which imported ones are free. The owner's Feb 18 counts are stale and have gaps (AM "0092–0142 (50pcs)" is 51 numbers; VM and TB have no range), so this is a fresh count.

**12.3 Petty Cash Fund, Sales Cash and Cash Handover** (ADR 0003)

1. **Petty Cash Fund** ₱800. Balance = 800 + Top-ups − petty Cash-outs; refuse a petty Cash-out above the balance.
2. **Petty Cash Top-up**: recorded by the Receptionist, moves Sales Cash into the fund; not an Expense. On Sunday/Monday the Front Desk suggests 800 − balance.
3. **New table `cash_transfers`**: `kind` (`handover`, `petty_topup`, `payroll`), `amount`, `businessDay`, `payrollId`, `note`, `createdBy`; for handovers also `receivedAmount`, `receivedAt`, `receivedBy` (User), `receivedByName` (free text when someone received it for the owner), `confirmedBy`.
   - Payroll release (`POST /payrolls/:id/release`) gets "Paid from shop cash", default on, recording a `payroll` transfer.
   - A transfer recorded after today's Day Close belongs to the next Business Day.
   - Transfers are not Expenses and stay out of `cash_outs`.
4. **Day Close counts all Sales Cash in the shop**: expected = last closed day's counted Sales Cash + cash received today − Sales-Cash Cash-outs − payroll/top-up/handover transfers. Petty Cash counted separately. Needs a one-time opening Sales Cash count. Change `packages/domain/src/day-close.ts`.
5. **Front Desk reminder**: always "Sales Cash in shop ₱X since <last handover>". Once every payroll of the last completed Pay Week is released **and** this week's Laundry is recorded, it becomes "All paid: hand over ₱X (keep petty cash at ₱800)".
6. **Cash Handover**: the Receptionist records the amount; status "Waiting for owner". Only the Super Admin clicks **Received**, entering the amount counted and "Me" or the name of who received it. Expected / handed over / received differences are kept and shown; confirm with a note is allowed.
7. **Owner view**: Sales Cash in shop, handovers waiting, history of handovers, top-ups and payroll paid.
8. **As built** (migration 0014): the `Cash` page (`/cash`) is the owner view, also visible to the Receptionist without the Received and count buttons. The one-time opening count is a `cash_transfers` row of kind `opening` ("Count sales cash in the shop", Super Admin; on the Go-live page since §48), and any later count restarts the running total the same way. Payroll release takes `fromShopCash` (default true). The "hand over" reminder fires once last Pay Week's Payroll is all released and a Laundry Cash-out exists this Pay Week, until a handover is recorded this Pay Week. Owner-only actions use the new capability `cash.receive`.

**12.4 Inventory: Storage, Shop Stock, Turnover, Receiving, Take-out Request, Item Kinds**

1. **Item Kind** on `items`: `consumable` | `reusable` | `equipment`. Inventory list filterable by kind. Migration: existing Items → `consumable`; the owner reclassifies in one list.
2. **Two locations.** Every Stock-in (Super Admin only) lands in **Storage**. **Shop Stock** = Received Turnovers − Uses − Discards. Lists show Storage, Shop and total.
3. **Receptionist loses** `inventory.po.request` and `inventory.receive` (and Record a Purchase). Hide those buttons in `StockTab.tsx` / `OrdersTab.tsx`.
4. **Take-out Request** (new table): Item (or free text for something new), qty needed, `low` | `out`, note, createdBy, resolvedAt/By. The Super Admin sees whether Storage has it and fulfils with a Turnover (buying first if needed) or dismisses. Resolved when its Turnover is Received.
5. **Turnover** (new table): Item, qty, date, optional Take-out Request, createdBy; `receivedQty`, `receivedAt`, `receivedBy`, note. Can be sent without a request. Appears on the Receptionist's **For Receiving** list with Voucher Endorsements. A shortfall stays counted in Storage and is flagged to the Super Admin to resolve. New capability `inventory.receive_turnover`.
6. **Use** (rename of Stock-out, Consumables only) and **Discard** (Reusable Supply/Equipment, reason `broken` | `worn_out` | `lost`), both from Shop Stock. Super Admin sees Discards as a replacement signal.
7. **Go-live**: today's on-hand counts become Shop Stock; a new step asks the Storage count per Item.
8. Purchases are expensed in the month bought (no depreciation, Equipment included).
9. **As built** (migration 0015): `stock_ins.location` and `stock_outs.location` (`storage` | `shop`), `stock_outs.kind` (`use` | `discard`) with `reason`, and new tables `turnovers` and `takeout_requests`. Existing stock rows were moved to `shop`. No new capability was added: the Receptionist's Use, Discard, Take-out Requests and Receiving all run under `inventory.stock_out`, and the Super Admin's actions (Stock-ins, Purchase Orders, Turnovers, resolving shortfalls, closing requests, Storage discards) under `inventory.po.approve`. The Receptionist no longer has `inventory.po.request` or `inventory.receive`, and the Purchase Orders tab is Super Admin only. For Receiving shows at the top of Inventory → Stock; Voucher Endorsements stay on the Vouchers page. A shortfall is resolved as "Still in my storage" or "Lost" (a Storage discard).

**12.5 Staff records and Certificates**

1. New `staff` fields: surname (existing `lastName`), first name, middle name, gender, birthdate, birthplace, civil status, religion, address, email, SSS no., PhilHealth no., TIN, Pag-IBIG no., hire date. Required: surname, first name, gender, birthdate, hire date. ID numbers get a length warning (SSS 10, PhilHealth 12, Pag-IBIG 12, TIN 9 or 12 digits) that never blocks saving.
2. Personal and government-ID fields are visible and editable by the Super Admin only.
3. **Qualification** per Therapist: NC-II holder, DOH-licensed, Nuat Thai trained only, experience only. Only DOH-licensed Therapists can be LMT class.
4. **Certificates** (new table): staffId, type (`nc2` | `doh`), number, issued, expires. Needs attention alert 60 days before expiry; an LMT whose DOH Certificate expired shows "licence expired" but isn't demoted automatically.
5. **As built** (migration 0016): the whole Staff settings API and screen were already Super Admin only (`settings.manage`), so no extra field-level hiding was needed. The API requires gender, birthdate and hire date only when a staff member is created; older records show "Personal record incomplete" and the edit form asks for them. Existing LMTs were set to `qualification = 'doh'`. Expiry badges show on the Staff list now; the Needs attention alert comes in 12.7.

**12.6 Employer Contributions, 2551Q and the Income Statement**

1. **Contribution brackets.** Per staff member, the owner sets the monthly salary base; the system computes monthly employee and employer shares from rate tables kept in Settings. Rates to re-verify against SSS/PhilHealth/Pag-IBIG official pages before building:
   - SSS 15% of MSC (EE 5%, ER 10%) + EC ₱10 (MSC < 15,000) or ₱30; MSC ₱5,000–35,000.
   - PhilHealth 5% split equally; base floor ₱10,000, ceiling ₱100,000.
   - Pag-IBIG EE 2% (1% if ≤ ₱1,500), ER 2%; fund salary cap ₱10,000.
   - Owner's current figures (EE monthly) check out: Therapists SSS ₱400 / PHIC ₱250 / HDMF ₱160 → ER ₱810 / ₱250 / ₱160 = **₱1,220**; Receptionist ₱850 / ₱422.50 / ₱200 → ER ₱1,730 / ₱422.50 / ₱200 = **₱2,352.50**.
2. **Weekly deduction** = monthly EE share ÷ number of Pay Weeks ending in that month (4 or 5), so each month adds up exactly. Replaces the fixed weekly `govSss`/`govPhic`/`govPagibig` amounts.
3. Each agency applies only once that staff member's ID number is entered (one Therapist has none yet); missing IDs show in Needs attention. On-call Therapists: none.
4. Monthly Employer Contributions draft as a Recurring Expense for the owner to confirm.
5. **Percentage Tax (2551Q)**: 3% of quarterly gross sales (Service payments after Discounts + Add-ons + Voucher sales on the day sold); expenses don't reduce it. Due the 25th day after quarter end (Apr 25, Jul 25, Oct 25, Jan 25), moved to the next working day if that is a weekend/Holiday. Home shows amount and countdown from quarter end, red in the last 7 days; **Filed** (date + amount paid) records the Expense and clears it.
6. **Income Statement** (Reports), month/quarter/year with the same period last year: Revenue (Services, Add-ons, Voucher sales; Discounts shown) less Commissions (by Service date), Receptionist pay (by DTR date), Employer Contributions, Royalty, Percentage Tax, Laundry, Petty cash, purchases (date bought) and other Expenses → Net profit.
7. **As built** (migration 0017): rates verified on sss.gov.ph (Circular 2024-006: 15%, EC ₱10 up to ₱14,500 MSC / ₱30 from ₱15,000) and philhealth.gov.ph (Advisory 2025-0002: 5%, ₱10,000–₱100,000), stored as pay rule `contribution_rates` and editable under Settings → Commission & Pay. Each staff member gets `contributionBase` (monthly salary basis); without one, Payroll keeps using the older fixed weekly amounts. Weekly deductions are still withheld only in weeks the person worked (the existing rule), so a missed week means that month is under-withheld. The Employer Contributions draft (category `employer-contributions`, one per month via `expenses.contributions_month`) is recomputed by the daily job for the current month and by a button on the new **Finance** page (`/finance`, `reports.all`), which also holds the 2551Q card and the Income Statement. 2551Q filings are `percentage_tax_filings`; marking one filed records a confirmed `bir` Expense. The Home reminder shows from quarter end until filed, red from 7 days before. Pending drafts (Royalty, contributions, recurring) are listed under the statement, not counted.

**12.7 Needs attention**

One list on the Super Admin's Home, with a nav badge: open Take-out Requests, Turnover shortfalls, Cash Handovers waiting, Certificates expiring, missing government IDs, 2551Q due. Each links to where it is acted on. (Approval email is still not set up.)

**As built:** `GET /attention` (Super Admin, `settings.manage`) also lists incomplete staff records and Expense drafts to confirm, and replaces the separate 2551Q bar on Home. Urgent items (2551Q in its last 7 days or late, out-of-stock requests, expired Certificates) come first with a red dot; the Front Desk nav item shows the count, red when anything is urgent. It refreshes every minute and after any action that can clear an item.

**Fix after 12.7: finishing guests on a day left open** (`d0d4f7a`, found by the owner on 2026-11-05)

A day left open with a guest not checked out could never be closed: the Front Desk board only shows today's guests, and the Day Close dialog listed the unfinished ones with no way to act on them. The API already allowed it (checkout records against the booking's own Business Day).
- `closingState` in `API/src/modules/days.ts` now sends each blocker's `status`, `guestName`, `serviceId` and `therapistName`.
- `DayCloseDialog` (`UI/src/pages/front-desk/DayDialogs.tsx`) offers per guest: **Check out** (done), **Done → check out** (in service), **No-show** (booked), **Cancel** (booked or waiting). Checkout opens the normal `CheckoutDialog` (its prop is now `CheckoutBooking`, a `Pick` of `Booking`) and returns to the dialog; once nothing blocks, the cash count shows.
- Test: "finishes and checks out guests left on an earlier day, then closes it" in `API/test/sales.test.ts`. API tests: 96.

### 14.3 Still open from earlier phases

- Night shift differential (see §13).
- Review of holidays and Happy Hours settings before go-live.
- Approval email domain (see §12.3).
- Whole-day offline entry: the paper sheet exists, but there is no bulk-entry screen.

## 15. Phase 13: owner's second batch of change requests (branch `cr-2`)

Every decision here was confirmed with the owner on 2026-11-05 (four grilling rounds, Q1–Q45). Vocabulary is in `GLOSSARY.md` (new: Reliever, Outside Reliever, Relief Shift, Reliever Login, Guest Record, Visit, Regular, Added Service, Front-desk Device, DTR Review, Payslip, Pay Breakdown, Adjustment, CA Repayment, Minimum Wage Rate, Paper Payslip). Security trade-offs are in ADR 0004 (Front-desk Device) and ADR 0005 (Reliever Login). Build on `cr-2`, one commit per slice, in this order; the next migration is `0018_*`. Nothing is built yet.

**13.1 Pay Breakdown, Adjustments, CA Repayment, Minimum Wage Rate**

1. **Payroll lines.** Split what `breakdownJson` already computes into named lines, stored on the Payroll so Payslip, Pay Breakdown and Paper Payslip all read the same thing:
   - Therapist earnings: Commission at normal rates; Holiday extra (Commission at Holiday rate minus what normal rate would have paid); Adjustments; Relief pay (13.7).
   - Receptionist earnings: basic pay; Overtime; Rest Day premium; Holiday pay worked (premium part) and Holiday pay not worked, shown apart; Adjustments.
   - Deductions: SSS, PhilHealth, Pag-IBIG, late, undertime, CA.
   - Late and undertime are today folded into paid minutes; show them as deductions at the day's rate so basic pay reads as days present × daily rate.
2. **Pay Breakdown** tab on `PayrollPage` (Super Admin only): one table per Pay Week, one row per person, a column per line above, totals row. Print-friendly.
3. **Adjustments** (new table `payroll_adjustments`: payrollId, label, amount signed centavos, reason, createdBy/At). Added and removed on draft Payrolls only, by the Super Admin, on both kinds. They change net and gross but not `basic` (13th Month). Staff see the label only; the reason is for the Super Admin and the audit log.
4. **CA Repayment**: new `staff.caRepayment` (centavos, default ₱500) for the Receptionist, set from her Staff record or the CA screen with quick picks ₱500 / ₱750 / ₱1,000 / custom. Generating a Payroll uses it, capped at the balance; `PUT /payrolls/:id/ca-repayment` still overrides one Payroll. Replaces "default to last week's amount". Therapist CAs unchanged.
5. **Minimum Wage Rate**: new `pay_rules` key `minimum_wage_daily`, ₱582 (Cebu), editable in Settings → Commission & Pay. The Receptionist's own ₱692 stays `staff.dailyRate` on her Staff record.
6. **As built** (migration 0018): lines are not stored. `payLines()` in `packages/domain/src/payroll.ts` derives them on read from `breakdownJson`, the Payroll's totals and its Adjustments; `GET /payroll/weeks/:start` and `GET /payrolls/:id` return `lines` and `adjustments` on every Payroll. New days in `breakdownJson` carry `holidayExtra` (Therapist) and `dailyRate`, `fullBasic`, `premium`, `lateDeduction`, `undertimeDeduction` (Receptionist); Payrolls generated before 13.1 show their day pay as basic pay with no late/undertime lines. Late and undertime are valued at the day's premium and are what the day lost, so they can be a centavo off a per-minute figure but always add up exactly. A Rest Day premium is its own line; every Holiday kind (Special Holiday and Regular Holiday, on a Rest Day or not) goes under Holiday premium. `payroll_adjustments` is keyed by week and person, so recomputing drafts keeps them; they change `gross` and `net`, not `basic`. Adjustments are added and removed with `POST /payrolls/:id/adjustments` and `DELETE /payrolls/:id/adjustments/:adjustmentId` (Super Admin, draft only); the reason is only returned to the Super Admin. `staff.caRepayment` defaults to ₱500 for everyone and is set from Payroll → Cash Advances ("Repays ₱X a week") through `PATCH /settings/staff/:id`. The Income Statement still counts Receptionist pay from day totals, so Adjustments are not in it yet. API tests: 98.

**13.2 My Pay for the Receptionist**

1. New page **My Pay** in the Receptionist's nav, read-only, her own records only (new capability `payroll.view_own`; the Reliever Login does not get it).
2. Lists her **released** Payslips (no drafts or approved-unreleased). Each shows coverage (Sun–Sat dates), daily rate, days present, the per-day lines (in, out, late, undertime, OT, day type), every 13.1 line, net, and a Print button (reuse `PayslipPage`).
3. **CA history**: each CA (date, amount), each repayment (Payroll week, amount), total CAs, total repaid, balance.
4. API: `GET /me/payslips`, `GET /me/payslips/:id`, `GET /me/cash-advances`, all scoped to the logged-in User's linked Staff record.
5. **As built** (no migration): nothing set `staff.userId` before, so the Receptionist's Staff record gets a **Login account** picker (active Receptionist logins only, one staff record per login), saved through `PATCH /settings/staff/:id` with `userId`. Until it is linked, My Pay says to ask the owner. The API is two endpoints: `GET /me/pay` (staff summary, released Payslips, and the CA ledger oldest first with totals taken, repaid and owed) and `GET /me/payslips/:id` (released and her own only, otherwise 404; Adjustment reasons left out). `payroll.view_own` is granted to the Receptionist role; the Super Admin holds it too but the nav item is hidden for her (`hideFor`). The printable payslip is now `PayslipSheet`, shared by the owner's Payslip page and My Pay. API tests: 99.

**13.3 Guest Records, Visits, Regulars**

1. New table `guests`: name, phone (optional), statutoryType (`senior` | `pwd` | null), statutoryIdNo, mergedInto, createdAt/By. `bookings.guestId` and `voucher_sales.guestId` (nullable); `guestName`/`guestPhone` kept for history and for Bookings without a record.
2. **Pick or create** in `NewBookingDialog` (Walk-in and Scheduled) and `SellVouchersDialog`: typing searches name and phone, pick one or create new. Leaving it as a typed name with no record still works.
3. **Checkout** pre-fills Senior/PWD and the ID number from the Guest Record; entering a new ID at checkout offers to save it to the record.
4. **Guests page** (Receptionist and Super Admin): list with search, Regular badge, Visits, last Visit; Guest page with visit history (date, Services, Therapist), average days between Visits, Vouchers bought. SC/PWD ID masked (`••••4821`) except at checkout and in the edit form.
5. **Visit** = a Business Day with at least one checked-out Booking for that Guest. **Regular** = at least 3 Visits in the last 90 days; both numbers are `pay_rules`-style settings (`regular_guest_rule`) editable by the Super Admin.
6. **Merge duplicates** (Super Admin only): moves Bookings and Voucher sales to the kept record, sets `mergedInto` on the other.
7. No backfill: Bookings and Voucher sales before this slice stay unlinked.
8. **As built** (migration 0019): `guests` table plus `bookings.guestId` and `voucher_sales.guestId`; the Booking and sale still copy the name and phone. `GuestPicker` (UI) is the shared pick-or-create control: typing a name or phone lists matches; otherwise "Save as a new Guest Record" (ticked by default) sends `saveGuest`, and `resolveGuest` in `API/src/lib/guests.ts` creates the record. `PUT /bookings/:id/guest` links a record to a Booking at any point before it is cancelled, so checkout can link a walk-in ("Link a Guest Record"). At checkout a saved SC/PWD ID picks that Discount and fills in the number; a new or changed ID is offered as "Save this ID to the Guest Record" and saved after the sale. Visits and Regular status come from `visitStats` in `packages/domain/src/guests.ts`; the rule is pay rule `regular_guest_rule` ({"visits":3,"days":90}), set on the Guests page by the Super Admin. The Front Desk shows a Regular badge. Routes: `GET/POST /guests`, `GET/PATCH /guests/:id` (`bookings.manage`), `POST /guests/:id/merge` (`settings.manage`). The full ID is only in `GET /guests/:id`; lists send `statutoryIdMasked`. A new buyer's record is inserted just before the Voucher sale batch, so a failed sale can leave a record with no Visits. API tests: 103.

**13.4 Added Services**

1. New `bookings.parentBookingId` (the Booking it follows). "Add Service" on an in-service Booking on the Front Desk: pick Service, Therapist (default the same one; any free clocked-in Therapist allowed), same Room; it starts when the current one ends and becomes `in_service` then automatically.
2. Warn, don't block, when the extra time runs into that Therapist's or Room's next Scheduled Booking, naming the clash.
3. **Rotation**: the Therapist goes to the back once, after the last linked Booking is done; an Added Service costs no extra Rotation place. Update `packages/domain` rotation rules and tests.
4. **Checkout** for the stay: one dialog listing every linked Booking, each with its own Discount (Happy Hours judged by that Booking's own start), SC/PWD ID entered once for all, one payment (Cash / GCash / split). Still one Sale per Booking (`sales_one_per_booking` unchanged); split payments apportioned across the Sales.
5. An Added Service can be cancelled until it starts; once started it is paid or made a Complimentary Service.
6. Day Close blockers (the `d0d4f7a` dialog) handle linked Bookings the same way.
7. **As built** (migration 0020): `bookings.parentBookingId` (no foreign key). `POST /bookings/:id/add-service` (`serviceId`, optional `therapistId`, `confirm`) creates the Added Service as a `waiting` walk-in with its Therapist and Room already set and `scheduledAt` at the expected start, so clash checks and held-therapist logic see it; one per Booking (add the next to the Added Service). A clash returns 409 `clash` until resent with `confirm`, and the reason is kept in the audit log. `POST /bookings/:id/done` starts the waiting Added Service in the same batch and returns `startedNext`; if its Therapist is busy elsewhere it stays waiting and is started from the list as usual. No Rotation change was needed: the same Therapist stays busy and goes to the back at the last Done. An unrequested parent's Therapist keeps the Guest unrequested; a different Therapist takes the Added Service as a normal Rotation turn (costs their place). Checkout is `POST /sales/stay` (items per Service, one payment, split in order over the Sales by `splitPayments`); it refuses while any Service of the stay is not done, or if a Service is left out. `GET /bookings/:id/stay` lists the stay (`stayOf` in the domain). The UI always checks out through `/sales/stay`, also for a single Service; `POST /sales` stays for one Booking. One SC/PWD ID number is entered for the whole stay. API tests: 105.

**13.5 Front-desk Device and Clock-in Screen** (ADR 0004)

1. **Mark this device**: the Super Admin, logged in on the reception PC, marks it in Settings. This stores a long random device token (hashed in a new table `front_desk_devices`: label, tokenHash, createdAt/By, revokedAt) and sets it in a long-lived cookie. Settings lists marked devices with date and lets the Super Admin remove one (re-mark when the PC is replaced).
2. The **login page** on a marked device shows a large **Clock in** button opening `/clock` without a User session. `/clock/staff` and `/clock/punch` accept either a User session (as today) or a valid device token; nothing else under the API does. PIN lockout rules unchanged.
3. Clock-in Screen shows the date and a running clock, and a banner "Regular Holiday: <name>" / "Special day: <name>" or "Regular day".
4. **Birthday**: after a successful clock-in (not clock-out) on the staff member's birthday, a full-screen celebration card ("Happy birthday, <Name>! 🎂", confetti) until the next tap, once per day. The Front Desk shows a highlighted banner all day: "🎂 Today is <Name>'s birthday, greet them!"
5. The Therapist's "Commission so far this Pay Week" after punching stays.
6. **As built** (migration 0021): table `front_desk_devices` (label, `tokenHash` unique, createdBy, `lastUsedAt`, `revokedAt`) in `DB/schema/users.ts`. Cookie `__Host-spa_device` (httpOnly, Secure, SameSite=Lax) lasts 400 days, the most browsers keep, and is renewed on the first use each day. `API/src/auth/device.ts` holds `markThisDevice`, `readDevice` and the `requireSessionOrDevice` guard that now fronts `/clock/*` only. Routes: public `GET /device` ({frontDesk, label}) for the login page; `GET/POST /front-desk-devices` and `DELETE /front-desk-devices/:id` (`settings.manage`), in a new Settings tab **Front-desk device**. The `/clock` page route no longer needs a login; on a 401 it sends the browser to the login page, and its back link reads "Back to log in" when no one is logged in. `GET /clock/staff` adds `today` (Business Day and its Holiday); `POST /clock/punch` adds `birthday` (first clock-in of the Business Day, `isBirthday` in `packages/domain/src/staff.ts`, 29 Feb celebrated on 28 Feb in other years) and `firstName`. `GET /front-desk` adds `birthdays` (display names) for the banner. Holiday and birthday follow the Business Day, so before 6:00am they are still the previous day's. API tests: 107.

**13.6 DTR bulk entry and DTR Review**

1. **Add missing entries** on `DtrPage`: pick one Staff member, add rows (Business Day, clock-in, clock-out), one shared reason with optional per-row reasons. New `POST /dtr/batch`; all rows saved or none, with the overlapping/invalid rows highlighted. Permissions as today: Receptionist for Therapists, Super Admin for anyone.
2. **DTR Review** tab (Super Admin): every entry with `source = 'manual'`, a correction, or no clock-out, regardless of date, newest first, filter by person. New `dtr.reviewedAt`/`reviewedBy`; editing an entry again clears them. Bulk "Mark reviewed".
3. **Needs attention** gets one item, "N DTR entries to review", linking to the DTR Review tab. The rest of Needs attention is unchanged (its title links were already what the owner wanted; no buttons).
4. **As built** (migration 0022): `dtr.reviewedAt`/`reviewedBy`; any correction clears them. `POST /dtr/batch` takes `staffId`, a shared `reason` and up to 14 `rows` (`clockIn`, `clockOut`, optional own `reason`); every row is checked against the person's other entries and against the other rows, and a failure returns 400 `invalid_rows` with `problems` (row index and message) and saves nothing. `GET /dtr/review` (optionally `?all=1` to include reviewed ones) and `POST /dtr/review` with `ids` use `dtr.correct.receptionist`, i.e. the Super Admin. "Missing its clock-out" means an open entry on a Business Day before today, so people currently clocked in are not listed. The Time Records page has **Add several days** beside the single **Add missing entry** (a time out earlier than the time in is read as after midnight), and a **To review** tab (`/dtr?tab=review`, the Needs attention link) for the Super Admin. `ApiError` in the UI now carries the error body. API tests: 109.

**13.7 Relievers** (ADR 0005)

1. **Relief Shift** on DTR: new `dtr.isRelief`. On the Clock-in Screen a Therapist clocking in can tick "Relieving the front desk today"; an Outside Reliever's clock-ins are always relief. Super Admin and Receptionist can set or clear it later on the DTR page (reason required). A Therapist on a relief entry is out of the Rotation; covering part of a day is a relief entry, then they clock out and back in normally to rejoin the Rotation.
2. **Outside Reliever**: `staff.kind` gains `reliever`, needing only name and PIN; `staff.reliefPay` (`on_return` | `weekly`, default `on_return`). No contribution base, no Government Deductions.
3. **Relief pay** (new domain function beside the Receptionist's day calculation): the Receptionist's DTR rules at the Minimum Wage Rate: late, undertime, OT and Holiday premiums apply; **no Rest Day premium**; no Government Deductions.
   - Shop Therapist: a Relief pay line on their Therapist Payroll for that Pay Week; not Commission, so not in the Year-end Bonus; their Government Deductions unchanged.
   - Outside, `on_return`: when the Receptionist next clocks in, the Front Desk shows "Pay <Reliever> ₱X for <dates>"; the button records a `relief_pay` Cash-out from Sales Cash (counted at Day Close, a staff cost on the Income Statement).
   - Outside, `weekly`: their own weekly Payroll (new `payrolls.kind` value `reliever`), same flow as the Receptionist's.
4. **Reliever Login**: one shared User with a new role `reliever`. Login is refused unless someone has an open relief DTR entry; every action under it is credited to that Reliever in the audit log ("Reliever Login (Marites)"). Capabilities: the Receptionist's minus Payroll generate/release (and minus `payroll.view_own`); Cash Handover included.
5. **Reliever Cash Handover**: after each Relief Shift's Day Close, the Front Desk asks the Reliever to record a Cash Handover of all Sales Cash in the shop (Petty Cash stays at ₱800), without the Payroll/Laundry reminder rule. The Super Admin confirms with **Received** as today.
6. **As built** (migration 0023): `dtr.isRelief`/`reliefPaidAt`, `staff.reliefPay`, kinds/roles/payroll kind `reliever`, Cash-out category `relief_pay`, and `audit_log.acting_staff_id` filled by a trigger (ADR 0005). Relief pay is `reliefDay` in the domain; a cover of 5 hours or less takes no meal break (confirmed by the owner on 2026-11-05). `GET/POST /relief-pay` pays short-cover Outside Relievers from Sales Cash; the Front Desk prompt shows whenever one is owed (not only right after the Receptionist clocks in). The Reliever Login session ends when no relief entry is open. Not checked in the browser: logging in with the Reliever Login, the long-cover payroll screen. API tests: 113.

**13.8 Paper Payslips**

1. Printable blank forms beside `PaperSheetPage`, half A4, two per sheet.
2. **Therapist**: name, Pay Week; 7 day rows (date, sales, commission, Holiday rate tick); CAs taken (date, amount); Adjustments; SSS / PhilHealth / Pag-IBIG; total CA; net; signatures.
3. **Receptionist**: name, Pay Week, daily rate; 7 day rows (in, out, late, undertime, OT minutes, day type); the 13.1 earnings and deduction lines; CA balance before, repayment, balance after; net; signatures.
4. **As built** (no migration): `UI/src/pages/PaperPayslips.tsx`, shown as tabs on the **Paper backup** page next to the front desk log, printed A4 portrait with two 138mm slips per sheet and a dashed cut line. The Therapist slip (for anyone with `payroll.therapist.generate`) adds a Relief pay column and prints today's Commission rates for the owner, blanks for the Receptionist (she can't read Settings). The Receptionist slip is the owner's only (`payroll.receptionist.manage`) and prints the premium rates from Settings. Phase 13 is complete; nothing is pushed.

## 16. Phase 14: owner's third batch of change requests (branch `cr-3`)

Grilled with the owner on 2026-11-06 (five rounds). Vocabulary is in `GLOSSARY.md` (new: Go-live, Daily Summary, Reject, Used Before Go-live, Deferred Deductions, Take-home Floor, Not Enrolled, Commission before Go-live). ADRs 0006–0008. Go-live is **Sunday 2026-11-08**. Nothing below blocks going live; 14.1–14.3 are the target for 2026-11-07. 14.5 and 14.6 must ship before the first Therapist Payroll. Next migration is 0024.

**14.1 Front Desk and small fixes**

1. **Today strip** at the top of the Front Desk: large Today's Sales (all money received today, Cash and GCash, including Add-ons and Vouchers sold, same as the sheet's NET SALES) and Today's Guests (checked-out Services, same as the sheet's # of Guest), with Turned away as a small third number.
2. **Turned away**: a Front Desk button records a Reject with a reason (`no_therapist`, `too_late`, `refused_safety`) on today's Business Day. Add to the Daily sales report.
3. **Hand over cash**: on the Front Desk only, the `hand_over` reminder becomes a red banner with the amount, how long it has been due and a large button. Unchanged when not due. After 24 hours it appears as an urgent Needs Attention item for the Super Admin. Day Close is not blocked. Track when the reminder first became due.
4. **Inventory**: the Stock view opens filtered to Consumables for the Receptionist and Reliever Login; All stays selectable. Super Admin still opens on All.
5. **Side menu** is fixed to the browser height: name, role and logout always visible, the menu itself scrolls.
6. **Business name and logo**: Super Admin edits them in Settings. Shown with "Spa System" beneath in the side menu, on the login page, the Clock-in Screen and printed Payslips; the name is also the tab title (the logo was the tab icon until §53). The image is shrunk in the browser before upload and kept in D1 (no R2 binding exists). A public read endpoint serves them because the login page has no session.

7. **As built** (migration 0024): `rejects` and `branding` tables, `API/src/modules/rejects.ts` and `branding.ts`. `GET /front-desk` returns `today`. The handover's due time is derived, not stored: `handoverState()` in `lib/sales-cash.ts` takes the later of the last release and the first Laundry of the week, and both `/cash/summary` and `/attention` use it. The logo lives in `branding.logo` as a data URL returned by the public `GET /branding`.

**14.2 Vouchers Used Before Go-live**

1. New Voucher status `used_before_golive` with optional date and note: no Sale, no Commission, no FOC, not in any report total.
2. Super Admin only, from the import form (for cards not yet in the system) and the Vouchers list, by single serial or serial range; then un-mark individual cards with a reason. Audited.
3. Redemption refuses these serials with a clear message.
4. Go-live status counts must stop treating them as unused (today it counts `imported` with no `redeemedSaleId`); show sold / used / still out.

5. **As built**: `POST /vouchers/import` with `state: 'used_before_golive'` inserts new cards and flips paper cards already counted as unused, so a range does both; anything else in the range is refused. Single cards use `POST /vouchers/:id/mark-used` and `/unmark-used`.

**14.3 Time record override**

1. The DTR Review tab gets Edit and Remove on each row. The Super Admin's own correction counts as Reviewed (today `PATCH /dtr/:id` clears `reviewedAt` for everyone); a reason stays required and the audit log keeps the original.
2. Once the Super Admin has reviewed or corrected an entry, the Receptionist can't change it and sees "Corrected by the owner".
3. Changing or removing a DTR entry in a Pay Week whose Payroll is approved or released is refused until that Payroll goes back to draft.

4. **As built**: `reviewStamp()` stamps the Super Admin's entries as Reviewed on add, batch add and correct. `lockedForDesk()` returns 409 `dtr_locked`, `payrollLocked()` 409 `payroll_locked`, the latter for the Super Admin too. It uses today's single Sunday–Saturday `payWeekOf`, so 14.5 must switch it to the person's own Pay Week.

**14.4 Backfill: Daily Summaries** (ADR 0006)

1. **New records**: `daily_summaries` (date, cash, gcash, oil, voucher, foc, commission, guests, therapists, rejects, laundry, expenses) and weekly Therapist commission for 2026 (week, staff, gross, days worked, deducted). Money received for a day = cash + gcash + oil + voucher − foc. The file's "Gross Sales" column is cash at value before FOC, so it is never used alone as money received.
2. **Upload** (Super Admin): this exact workbook, `2026 Monthly Sales.xlsx`, parsed in the browser by its known layout (`JAN`–`DEC` rows 6–36, `Therapists`, `Summary`), with a preview, fixes in the preview, and re-upload replacing a month. A date with real Sales is refused. Warn when commission is high or low against sales or a day has an odd sales-per-Guest.
3. **Add/edit form** for one Daily Summary (Super Admin), for Nov 1–7 after go-live and for typos.
4. **Known corrections**: Oct 28 Gross 5,750 (file has 570); Jan 26 commission 2,565 (file has 265); Oct Receptionist 18,916.69, VECO 9,265.77, Supplies 12,520, Maintenance 13,998. Apr 2–3 were closed. Nov 1 data is not in the file yet.
5. **Totals**: the monthly rows are official. Daily Laundry and Expenses only draw the daily chart and are never added on top. January's Miscellaneous excludes Maintenance while Feb–Sep include it, so import Maintenance separately and take Miscellaneous as the daily Expenses total, never `Summary` row 18.
6. **Expense mapping**: VECO → Electricity; Laundry → Laundry; Supplies → Supplies and tools; Miscellaneous → Other; Maintenance and Government remittance → new categories; the Bookkeeping row split by its `Summary` rows 49–75 into Bookkeeping, BIR and Business permit. Commission and Receptionist are pay lines, not Expenses. Supplies come in as a monthly total, not Stock-ins.
7. **Commission in the Income Statement** is the sum of daily commission, not the weekly-grouped `Therapists` row, so it matches how live months work. The weekly data feeds Year-end Bonus and opening balances only.
8. **Government remittance**: the Expense is remittance minus what was withheld from staff, because Commission and Receptionist pay are gross. Penalties stay in full. A month where withheld exceeds remitted records 0 and carries the difference forward, so the year total is right. Withholding comes from the weekly figures in the two workbooks (Receptionist ₱317 a week through Feb, ₱368.13 from March).
9. **Royalty**: Jan–May imported as paid, Jun–Sep payable, all at 3% of the daily cash column (Jan 7,326.00, Feb 5,034.30, Mar 4,768.50, Apr 4,845.30, May 6,774.60; Jun 6,078.00, Jul 5,920.80, Aug 5,974.80, Sep 5,577.30). October is payable at the corrected rule, ₱6,436.20. Those statements are fixed amounts that the monthly recompute must not touch. From November the existing rule applies, with Daily Summaries contributing money received less oil. Payable total ₱29,987.10.
10. **2551Q**: import as filed Q4-2025 15,209.40, Q1 17,285.40, Q2 18,198.30, Q3 17,135.70. Their base is NET SALES, which matches the existing rule. Daily Summaries count toward the current quarter.
11. **Reports**: Daily sales, Income Statement, Royalty and Percentage Tax add Daily Summaries; those days are labelled "Summary only". Service, Discount-type and Guest detail say not available before go-live.
12. **Past Payslips** (Receptionist only): a second upload, `Receptionist Time Record.xlsx`, sheets `Summary` (rows 245–288: 44 Pay Weeks, Dec 28, 2025 to Oct 31, 2026) and `Timesheet` (daily times). Stored as they are in their own record, never recomputed with the live rules: coverage, daily rate, days worked, basic, Overtime, holiday and Rest Day pay, late/undertime, SSS, HDMF, PhilHealth, CA repayment, gross, net, date paid, plus each day's times and holiday name. Older years in the file are ignored. Not real DTR or Payrolls, so DTR Review, Payroll, Day Close and the CA ledger are untouched. Skip the junk in the `Savings` column and the `#VALUE!` date paid on row 280. The owner's notes column is not imported.
13. **Shown** read-only in My Pay and to the Super Admin, in the Payslip layout, labelled "Before go-live", after her released Payslips. Printable. The week of Nov 1–7 is added by re-uploading once it is in the file. Her monthly row in the Sales workbook stays the Income Statement figure: it equals these weekly grosses grouped by the month holding most of the week.

14. **As built** (migration 0025): parsing lives in `packages/domain/src/backfill.ts` and runs in the browser on plain rows from `exceljs`, lazy-loaded (`UI/src/lib/backfill.ts`), so it is unit-tested without Excel. The page is `/admin/backfill`. `PUT /backfill/months/:month` replaces one month, and months are saved one at a time. `lib/daily-summaries.ts` adds Daily Summaries to Royalty, Percentage Tax and the Income Statement; `royalty_statements.fixed` keeps imported statements from being recomputed. New Expense categories `maintenance` and `government`.

**14.5 Therapist Pay Week** (ADR 0007)

1. Therapists run Monday–Sunday; the Receptionist and weekly Outside Relievers stay Sunday–Saturday. `payWeekOf` and friends take the staff kind; check Payroll generation, CA cap and repayment, Clock-in Commission so far, `weeklyPart`/`payWeekEndsIn`, Reports, and the Cash Handover rule.
2. Cash Handover reminder: due once the last finished Therapist Payroll is released and Laundry paid. The Receptionist's Payroll no longer gates it unless it was paid from the shop.
3. **First Therapist Payroll, Nov 2–8**: a Commission before Go-live box per Therapist. The Payroll can't be approved until it is filled. Nov 2–7 are exempt from "every day closed". It counts toward the Year-end Bonus.

4. **As built** (migration 0026): `payWeekOf(date, kind)` and `lastCompletedPayWeek(date, kind)` default to Sunday–Saturday; `weekFrom(start)` is used wherever a week is already known, so older Sunday-based Therapist Payrolls still display. A week's start day decides whose it is (`weekKindsOf`): `/payroll/weeks/:start` returns only Therapists for a Monday and everyone else for a Sunday, and the Payroll page switches between them. `weeklyPart` follows the weekday of the week's end. Commission before Go-live is kept in `past_therapist_weeks` for that week, read into `payrolls.commission_before`. `go_live_date` is a pay rule, so days before it never hold a Payroll back.

**14.6 Deferred Deductions, Not Enrolled, exact amounts** (ADR 0008)

1. On each Therapist Payroll: take this week's Government Deductions only, as far as the Take-home Floor (`pay_rules`, ₱1,000) allows; the rest goes on the balance. The balance is not collected automatically (owner's decision, 2026-11-07): it comes off the last working week, the Year-end Bonus, or sooner if the Therapist asks. No choice for the Receptionist; the Super Admin can override on a single Payroll, and can record that the Therapist agreed to a deduction under the floor. A ledger like `ca_ledger`, shown on the Payslip and Pay Breakdown. Replaces the spec line that net can go negative.
2. A week with no work takes nothing from pay, but its deductions still go on the balance, since the shop remits them anyway (owner's decision, 2026-11-07). Not for someone who has left or not yet started. The Payslip's Last working week button takes everything owed, ignoring the Take-home Floor, up to the pay after Cash Advances.
3. **Opening balances** through Nov 1: 24 weeks at ₱204.50, no-work weeks included and Cabiles's weeks 10–13 left out because March was not declared. Nerosa ₱1,022.50 (7, 14, 16, 29, 30), Navarra ₱1,022.50 (1, 2, 14, 17, 40), Cabiles ₱818.00 (9, 14, 16, 17), Isidro Albert ₱818.00 (3, 11, 20, 21), Gura ₱613.50 (1, 2, 14), Isidro Alma ₱409.00 (11, 38), Ocariza ₱204.50 (8); Ausencillo and Vecin nil. Total ₱4,908.00, set by clicking weeks on or off; the record suggests 28 weeks, ₱5,726.00, until Cabiles's four are clicked off. Week 45 onward is handled by the system.
4. **Not Enrolled** mark on the Staff record (Vecin, Cristina): no deductions, no Employer Contributions, no missing-ID alert, visible on the record.
5. All other Staff are set at their actual bracket (Therapists ₱8,000), so `weeklyPart` splits the monthly share exactly: ₱212.50 in a 4-week month, ₱170 in a 5-week month. Check: the forecast reproduces about ₱20,553 a month.
6. Owner's follow-up, not code: written consent for deductions from the bonus; bookkeeper to confirm coverage for Vecin and the flat bracket.

7. **As built** (migration 0026): `deferDeductions()` in the domain; the room is the smaller of earned − Take-home Floor and earned − Cash Advances. This replaces §5.7's "net pay can be negative" for Government Deductions. `payrolls` gains `gov_deferred`, `gov_collected`, `gov_balance_before`, `gov_override`; `gov_sss/phic/pagibig` stay the week's full shares, since the shop remits them regardless. `deduction_ledger` is written on approve and removed on back-to-draft, so a draft owes nothing. Approve recomputes and refuses (`stale`) if the figures moved; Adjustments and Cash Advances refresh the draft. Payslip shows one signed Deferred Deductions line. Tab: Payroll → Deferred Deductions, which suggests each opening balance from `past_therapist_weeks`.

**14.6a Payroll totals and past Therapist Payrolls** (added 2026-11-07)

1. Payroll → Totals, Super Admin only: `GET /payroll/totals?period=week|month|year&date=`, in `API/src/modules/payrollTotals.ts`. Live Payrolls plus `past_therapist_weeks` and `past_payslips`. A Payroll counts in the period holding its middle day, so a week across two months goes to the one with most of its days. This reproduces the owner's June, August and September lists, except the last Receptionist week of September, which differs by ₱118.49. Draft Payrolls count, with a notice.
2. Print payroll list follows the owner's monthly PDF: business name, contact number, address, then No., Last, First and Middle Name, Civil Status, Gross Salary, Salary Basis, Remarks. Not Enrolled staff are left off unless ticked, as on those PDFs. Contact number (migration 0029 renames `tin`, since production had already run 0028) and address are new Business settings, kept out of the public `/branding`.
3. The Receptionist already sees live Therapist weeks. Added: Pay Breakdown, and weeks before Go-live read only from `past_therapist_weeks`.

**14.8a Guests not served on the Dashboard** (added 2026-11-07): No-shows, cancellations and Rejects for the month, who didn't show with their count to date, and the latest cancellation reasons. An Added Service that was cancelled doesn't count. No migration.

**14.7 December pay**

1. **Year-end Bonus** (Therapists only) covers every Pay Week since last year's cut-off through the last finished one before computing. For 2026 that is Dec 29, 2025 to Dec 13, 2026, weekly sheet data plus live Sales. The next year starts Dec 14. Today it sums Jan 1–Dec 31 Sales.
2. Takes off any remaining Deferred Deductions as a line.
3. **Percentage suggestion**: the Super Admin sets the share of the year's profit to give (default 30%). Suggested % = that share × (profit after the Receptionist's 13th Month Pay) ÷ total Commission, to the nearest 0.5%, shown against the usual 5–7%, with the peso cost and profit left at a few percentages. The owner still chooses. A loss year says there is no room and leaves the choice open. Not applied to the Receptionist.
4. **13th Month Pay**: an opening basic-pay figure, editable, added to live basic pay. From the file's numbers: Jan 4–Oct 31 basic ₱192,463.00 less late/undertime ₱1,393.96, plus Jan 1–3 at ₱605 (₱1,815.00), is ₱192,884.04. Add Nov 1–7 when known. The file's rates stand: ₱605 to Feb 28, ₱650 from Mar 1, ₱692 from mid-October.
5. **Receptionist's opening CA balance** at go-live: ₱5,000 after the Oct 25–31 week, less any Nov 1–7 repayment, editable. Her standing CA Repayment is ₱500.

6. **As built** (migration 0027): `bonusPeriod`, `bonusDeduction` and `suggestBonus` in the domain. `bonuses` gains `deduction`, `period_start`, `period_end`; `amount` stays the whole bonus, so the Income Statement cost is unchanged, and take-home is `amount − deduction`. The cut-off is fixed once any of the year's bonuses is paid. Deferred Deductions move to the ledger (`bonus`) on Mark paid, not on compute; Mark paid refuses (`stale`) if the balance has moved. The suggestion's profit is the Income Statement over the bonus period, with bonuses paid added back, less 13th Month Pay as computed or as the basic pay so far gives. `opening_basic_pay` holds the 13th Month opening figure per year, suggested from Past Payslips (basic less late and undertime). The Receptionist's opening CA uses the existing opening balance, filled in from the last Past Payslip.

**14.8 Dashboard**

1. Super Admin lands on a new **Dashboard** at `/`; Front Desk becomes its own menu item; the Receptionist and Reliever Login still land on Front Desk. Needs Attention and its badge move here. Keep `/?close=1`-style links working. Staff birthdays appear here.
2. Current/previous month switch. Sections: **Top**: Needs Attention, Sales, Expenses, Profit, Cash in vs out. **Daily**: sales vs expenses by day. **Must pay**: government remittance forecast, 2551Q forecast, Royalty paid or not. **Costs**: Electricity trend, Payroll total, Discounts by type. **Guests**: average Guests by weekday, Rejects, top Therapists, top Services. **Stock**: Consumables used.
3. Definitions: forecasts are so far + daily average for the rest of the period. Cashflow is money in vs money actually paid out, no bank balance. Weekday chart uses averages. Top Therapists rank by Regular Price sales, top Services by sales, both from go-live. Consumables is cost per Guest against the 3-month average, flagged above +20%, "building baseline" until a full month exists.
4. Also: unused Voucher liability, month-end profit forecast, average sale per Guest, Day Close cash variance.
5. Insights only; detail stays in Reports. Reuse the hand-rolled SVG in `UI/src/pages/reports/Charts.tsx`; no chart library.
6. **As built**: `GET /dashboard?month=` in `API/src/modules/dashboard.ts`, built on the Reports queries and `statementFor`; forecasts and the Consumables rule are in `packages/domain/src/dashboard.ts`. No migration. `/` shows the Dashboard to whoever holds `reports.all`; everyone else, and any `/?…` link, goes to `/front-desk`. Cash out is the Income Statement's costs with live pay replaced by Payrolls actually released, plus On-call Commission and Cash Advances. Government remittance is both shares for active enrolled staff. Consumables are priced at each Item's average purchase price, and a baseline needs a whole calendar month after Go-live. The charts are in `UI/src/pages/dashboard/Charts.tsx`.


## 17. Phase 15: owner's fourth batch of change requests (branch `cr-4`)

Grilled with the owner on 2026-11-08 (three rounds), then adjusted while the owner tested. Vocabulary is in `GLOSSARY.md` (new: Owner's Set-aside, Top-up, Service Change, Therapist Change, Reserved, Grace Period, Catch-up Day; Add-on is gone; Go-live now means 2026-11-02). ADR 0009 covers the Nov 2–8 entry. Migrations 0030–0032. **Next migration is 0033.**

**Status:** merged (`main` `aa727eb`) and deployed. **Before (2026-11-08):** all of this is pushed to `cr-4` at `a6c5da6`, on top of the contact number fix `5d43917`. Not merged, not deployed. 447 tests pass (240 domain, 207 API); typecheck, lint and build pass. Merging or Deploy all runs migrations 0029–0032 on production.

**Pick up here, in order:**

1. Owner opens the PR from `cr-4` to `main`, checks CI, merges. Must be live before the Front Desk opens at 2pm on 2026-11-09. Then `/api/v1/health` should report `0032_catch_up_week`.
2. Check production for test sales dated Nov 2–8 and void them: they would show in the Nov 2–8 entry and count in its totals, with no Remove link.
3. On 2026-11-09, **before the first Guest**: Cash → Count sales cash in the shop. Counted earlier, it lands on Nov 8 and that day's entered cash is added on top.
4. Payroll → Cash Advances: the Receptionist's opening balance, with this week's payroll taking the repayment.
5. Go-live → Nov 2–8 entry, each day from the paper records.
6. From 2026-11-09, generate Payroll: Therapists week of Nov 2, Receptionist week of Nov 1 (Sunday–Saturday, so Nov 8 falls in their next week). Compare with the manual computation.
7. Finish testing the data migration locally, then upload the workbooks to production. The local database was reset on 2026-11-08 to a fresh install with only the Super Admin login.

**15.1 Commission and Oil** (migration 0030)

1. **Owner's Set-aside**: ₱50 from 2026-11-02 on ARO, HOIL and HSTN, not C3–C5. Commission = (Regular Price − Set-aside) × rate, on Holidays, FOCs and discounted sales too. ARO pays 195 Regular / 260 LMT, or 325 / 390 on a raised Holiday.
2. Bookkeeping only: it stays in Sales, Royalty Gross Sales and Sales Cash. The workbook shows ₱40 through September and ₱50 from October, which is why it is dated like prices.
3. **Oil** is no longer added to money received. Jan–Oct falls by ₱4,340; Royalty is unchanged, since it never counted Oil. Daily sales shows an Owner's Set-aside column for information.
4. **Add-ons retired**: Extra oil off, gone from checkout, reports, Settings and the Price List. `addons` and `sale_addons` tables stay.
5. **As built**: `service_set_asides` table (dated), `sales.set_aside` snapshot, `commissionFor(price, rate, holiday, setAside)`. Settings → Services has a Set-aside button.

**15.2 Rotation, reservations, No-show** (no migration)

1. Any LMT goes ahead of everyone from clock-in, at any hour, until they finish their first Service (un-requested only, until §50 counted requested ones too); several LMTs go in clock-in order. After that turn a later clock-in joins at the back. The shop's 3pm LMT start has no system effect.
2. Only a Scheduled Booking naming a Therapist holds anyone. From 30 minutes before, the board tags them Reserved and they stop being Next.
3. **The rule**: a Service with a held Therapist must be due to end by 30 minutes before the reservation. A 1-hour walk-in an hour before is denied; a 30-minute one is allowed. It applies to Rotation (skipped, place kept), named walk-ins, Top-ups, Service Changes, Added Services and Therapist Changes. Hard denial, no override. Clock seconds are ignored.
4. Moving, cancelling or changing the Therapist on a named reservation needs a reason and "The guest asked for this"; the Super Admin needs only the reason. New Move button on the Front Desk.
5. **No-show**: a Scheduled Booking not marked Arrived closes itself 15 minutes after its time. Rotation place unchanged. Manual No-show is hidden on named reservations.
6. **As built**: `computeRotation` takes `isLmt`. `closeMissedBookings()` and `holdSpan()` in `lib/front-desk.ts`, run lazily from `frontDeskState`. `reservedClash()` in `modules/bookings.ts`.

**15.3 Changes during a Service** (migration 0031)

1. **Top-up**: singles only, 30-minute steps, repeatable, same Booking and sale, no extra Rotation cost, no second Set-aside.
2. **Price**: Foot and Back at either length use the 30-minute price in Settings (₱250), and each full extra hour costs the 1-hour price (₱450), however it was added: 2 hours of Foot is ₱900. Other 1-hour Services are half their Regular Price. 1.5-hour Services take a chosen 30-minute head, back or foot massage at its price. Head Massage is an inactive Service (`head-30`, ₱250) so its price is editable.
3. **Discounts**: Senior/PWD on the whole bill; Voucher on the original Service only; Happy Hours on the original Service, later also one more full hour of Top-ups (§20); Complimentary covers all. Commission on full prices less the Set-aside.
4. **Service Change**: during service or before payment, reason required, full price of the new Service only, counted from the original start, clears Top-ups. A warning if the new Service is shorter than the time used.
5. **Therapist Change**: during service, reason required, new Therapist must be free. Clock runs on, whole Commission to the new one. The replaced Therapist keeps their old place, passed only by named Guests. The new one loses a place when done unless the Guest named them.
6. **As built**: `booking_top_ups`, `therapist_changes`, `sales.top_ups_total`; `sales.regular_price` includes Top-ups. `modules/service-changes.ts`, `lib/top-ups.ts`, `packages/domain/src/topups.ts`.

**15.4 Booking and the room card** (added while testing, no migration)

1. **How long** on the booking form: the menu time by default, or up to 3 hours longer in 30-minute steps, charged as Top-ups. Not on Combos, and never shorter than the menu.
2. **Room card**: Add time, Service, Therapist, Done · name, with the Therapist's name as the largest line. Done asks for confirmation. Service asks one question: change to a different service, or add another after this. With a service already following, it goes straight to change.
3. **Added Services** can be any Service. A non-foot Service after the Room 8 recliner resets that Room as a floor bed, with a note to the desk.
4. **Starts by itself**: at time up, if the same Therapist does the next one, the first closes and the next starts from the moment the first ended. `startFollowingServices()` runs lazily from `frontDeskState`, so up to about 15 seconds late on screen. A different Therapist still waits for the desk.

**15.5 Reports and menu** (no migration)

1. Receptionist: From/To dates defaulting to today. Reliever stays on today only, without the new reports, because the login may be used by a Therapist.
2. **Therapist Sales** (`therapist-detail`): one line per Service, pick one or All, subtotals per Therapist. **Therapist Changes** (`therapist-changes`): when, Service, replaced, new, minutes served, reason.
3. Price List and Paper backup hidden for Receptionist and Reliever; the Super Admin keeps them.

**15.6 Nov 2–8 entry** (migration 0032, ADR 0009)

1. Super Admin page at `/admin/catch-up`, one tab per day: time records with a Relief Shift tick, sales lines (time, Service, Therapist, Discount, Payment), Expenses, Cash Advances. Sales are priced by the same code as checkout. No Top-up field; a change that week is entered as the final Service and Therapist.
2. `go_live_date` is now 2026-11-02, so Commission before Go-live no longer applies to any week; its code and box remain, unused. Nov 2 is a special Holiday that raises Commission (50/60) and pays the Receptionist the special-day premium.
3. Days close with no cash count. On-call Commission counts as already paid. Cash Advances don't touch Sales Cash. `sales.catch_up` marks these Sales; only those can be removed on the page.

**15.7 Small additions** (no migration)

1. A rejected save names the fields ("Please check: Hire date, Email."). The Staff form also turns them red. Date boxes refuse five-digit years.
2. First names and surnames are saved with each word capitalized, on the Staff form and for on-call staff. Middle name and Shown as stay as typed.
3. The Receptionist can add an On-call Therapist from the Front Desk (+ On-call): name and PIN, always at the Regular rate. Not the Reliever login.

**Checked by automated tests only, not yet by hand:** the Reliever's menu, submitting a Therapist Change or Service Change, the Combo room card, the automatic start of an Added Service, Therapist Sales with subtotals, Expenses and Cash Advances on the Nov 2–8 page, and generating Payroll from that page.

**Known small things:** pressing Esc on Add time or Change service during checkout also closes checkout. A Guest who runs over shows the next service already counting down.

**Worth confirming with the owner:** a Guest asking for longer upfront pays the same as one who extends. An extra hour of foot or back on a 1.5-hour Service costs ₱450, not ₱500.


## 18. Phase 16: owner's fifth batch of change requests (branch `cr-5`)

Grilled with the owner on 2026-11-10 (two rounds). Vocabulary is in `GLOSSARY.md` (new: Auto Clock-out, Late Entry, Opening Count; Day Close, DTR Review and Shop Stock updated). Migrations 0033 (`dtr.auto_clock_out`) and 0034 (`bookings.entered_late`, `late_checked_at`). **Next migration is 0035.**

**Newer status: see §26 (2026-11-12).**

**Status:** `cr-5` is merged and deployed, and 16.9 with `cr-6` (§19). **Before (2026-11-11):** CR-5 is merged to `main` (`3bfab98`) and deployed: migrations 0033-0034 are on production, and 16.1-16.8 are live. The only CI failure on the PR was the Top-up test during Happy Hours; its checkout now passes no Promo. One follow-up is on branch `cr-6` (16.9), pushed at `8149942`, **not merged or deployed**; it has no migration. 463 tests pass (249 domain, 214 API). Typecheck, lint and build pass. Not tried by hand: the 6:00am cron, a Late Entry that is still in service, and saving an uploaded Opening Count (covered by an API test).

**Pick up here, in order:**

1. Owner opens the PR from `cr-6` to `main` (title: "Happy Hours includes its end time: a 6:00pm start gets the discount"), checks CI, merges. No migration, so health still reports `0034_late_entry`.
2. **Finish Nov 9** once 16.9 is live, on Correct sales, day 2026-11-09. Production now reads expected cash ₱4,650, counted ₱5,150 (the duplicate sale in 16.8.7 is already voided).
   - Re-save the start time 6:00 PM on the 6:00 PM Swedish services that really paid the Happy Hours price. With both, expected drops to ₱4,550; with one, ₱4,600. The owner is checking with the Receptionist which.
   - Correct count to ₱4,600, what the owner received.
   - Record the ₱4,600 Cash Handover for Nov 9 and confirm receipt.
3. If the Receptionist still lacks "Log out anyway", her tab is stale: reload with Ctrl+F5. The live bundle has it.
4. Correct the Receptionist's Nov 9 clock-in if not done yet (the overlap that refused it is gone).
5. Re-enter Nov 2-8 from paper on the Nov 2-8 entry page, then generate Payroll for the weeks of Nov 1 (Receptionist) and Nov 2 (Therapists).
6. Upload the Opening Counts for the Shop and Storage.
7. After the test week, collect the Receptionist's feedback as the next batch.

**Offered, not yet asked for:** an "Order" button on Shop requests, to turn a take-out request straight into a Purchase Order; and a "new version, reload" prompt (or auto-reload) for tabs left open across a deploy.

**As built, worth knowing:**
- Late Entry is a checkbox on the New walk-in form ("Already served before I could record it"), which then asks Therapist, Room, Started at and Finished at. The 30-minute Reserved rule is not applied to Late Entries, since the Service already happened. The Super Admin ticks them on the Dashboard card "Guests entered late".
- Auto Clock-out also runs from a new 06:00 Manila cron (`0 22 * * *`) and lazily whenever the Clock-in Screen or Front Desk loads.
- Logout with an open day returns `day_open` unless the body has `force: true`; the sidebar offers Go to Day Close or Log out anyway.

**Context:** the week from 2026-11-09 is the Receptionist's test week on the live system. Its records are real (Payroll, Royalty, Sales Cash); there is no test mode. Her feedback comes back as the next batch.

**16.1 Clear sample records up to Nov 8** (one-off script, not a migration)

1. Delete everything with a Business Day on or before 2026-11-08: DTR, Sales with their Bookings and related rows, Voucher Sales (their cards go back to unsold), Expenses, Cash-outs and Cash Advances, Day Closes, Cash Handovers, Rejects, Payroll for the weeks of Nov 1 and Nov 2, and Guest Records that exist only because of those Sales.
2. Keep: Daily Summaries, Past Payslips, opening balances (including the Receptionist's opening Cash Advance and the Sales Cash count, even if dated Nov 8 or earlier), staff, settings, the Item catalog. The dry run lists any kept opening rows separately.
3. Nothing real was entered for Nov 2-8 yet; the owner re-enters those days from paper on the Nov 2-8 page afterwards.
4. **The owner runs it**, not the agent: a dry-run SQL that only counts per table, a Time Travel restore point first, then the delete. The script stays local (git-excluded); it touches no names.
5. **Done 2026-11-10.** The owner ran it on production; every DELETE count afterwards was 0. `node scripts/one-off/purge.mjs` also has `list` (what is left from Nov 9 on), `cash` (where the Front Desk's Sales Cash comes from) and `fix-nov9`, all read-only except `fix-nov9`.
6. **Two D1 limits found on the way:** `wrangler d1 execute --remote --file` uses the import API, which refused the owner's OAuth login (code 10000), so SQL goes through `--command` instead. D1 also refuses a long `UNION ALL` ("too many terms in compound SELECT"), so the dry run returns one row of counts, printed one per line.
7. **Nov 9's Day Close was corrected.** It had expected and counted the cash including the sample records from before Nov 9, and Sales Cash is anchored on the latest Day Close count, so the Front Desk kept showing that figure after the delete. `fix-nov9` set Nov 9's expected and counted cash to that day's own cash only (its services less GCash, no cash-outs), with an audit log entry `day.close_corrected`. Lesson: after deleting past cash records, check the Day Close counts that follow them.

**16.2 DTR overlap message** (no migration)

1. The overlap error names the clashing entry, its times and the Business Day it is filed under, and tells the user to open that day. Cause of the owner's Nov 9 case (likely, unverified): a sample entry from Nov 8 or earlier left open, which the Receptionist's first tap on Nov 9 clocked out at about 2pm. 16.1 removes it.

**16.3 Logout and Day Close** (no migration)

1. Logging out no longer requires Day Close for the Receptionist or Reliever, so a Reliever can finish a day the Receptionist started. With a day open, logout asks once: Log out anyway, or Go to Day Close.
2. "Close the day" on the Front Desk is solid red whenever a Business Day is open, older unclosed days included.
3. Closing always asks for confirmation before it locks the day, naming the day and who will be clocked out.
4. Dropped: ending the login when the browser closes.

**16.4 Auto Clock-out** (migration: a marker on DTR)

1. Day Close clocks out everyone still clocked in, the closer included, at the close time.
2. At 6:00am (a new daily cron, `0 22 * * *` UTC, and lazily when the Clock-in Screen or Front Desk loads), anyone still in is clocked out at that Business Day's Day Close time, or 11:00pm if it was never closed.
3. Each is marked "Auto clock-out" and goes on DTR Review. A Receptionist's Overtime therefore never runs past the close.

**16.5 Late Entry** (migration: entered-late marker on bookings). As agreed 2026-11-10:

1. The Walk-in form gets "Started at" (default now) and optional "Finished at"; a past start also asks Therapist and Room.
2. Today's Business Day only, never before the Therapist's clock-in; if they did not clock in, the desk adds the time record first (goes to DTR Review).
3. Rotation follows the real times.
4. Marked "Entered late" with when it was entered, shown in the Finished list and Therapist Sales, and counted in the Super Admin's Needs Attention, since a past time can earn Happy Hours.
5. A Therapist or Room recorded as busy at that time is refused.
6. Paper backup stays hidden from the Receptionist.

**16.6 Voucher list filters** (no migration)

1. New Service filter. Status choices: Unsold (in shop), Sold (all), Sold and unused, Used (redeemed or Used Before Go-live), Voided. Super Admin and Receptionist both.

**16.7 Opening Count upload** (no migration expected)

1. Inventory -> Catalog -> Upload opening count: pick Shop or Storage, one .xlsx each, columns Item, Quantity, Unit, Kind; Unit and Kind needed only for new Items. Template to download.
2. Preview before saving: names matched ignoring case, matches and new Items shown apart; new Items created on save.
3. Saved as an Opening Count dated the upload day, through the existing `/inventory/opening` logic: no Turnover, Receiving or Expense. Uploading again replaces that place's count for the Items in the file.

**16.8 After the first push** (no migration; asked by the owner the same day)

1. **Sales per therapist** charts and ranks Therapists by sales at Regular Price, not Commission, which would always put LMTs first for the same work.
2. **Therapist Sales** has a Guest column (Walk-in guest when no name was taken).
3. **Correct sales** (Super Admin, `/admin/correct-sales`): pick a Business Day, see its finished Services and Day Close.
   - *Correct start time*: moves a finished Service to when it really started, same length, same Business Day. A Sale with no Discount or a Promo is priced again by the checkout rules, so a Happy Hours missed because the time was wrong now applies; the difference comes off its cash payment (else the first). On a closed day, its expected cash and variance follow; what was counted stays. Commission doesn't change. Audit log `booking.correct_start`. API `POST /sales/correct-start`, `GET /sales/day-detail`.
   - *Correct count*: the cash really counted at a past Day Close; the variance follows and Sales Cash runs on from it. Audit log `day.counted_corrected`. API `POST /days/:date/counted`.
   - Why not reopen the day instead: an earlier open day blocks new walk-ins until it is closed again, so correcting a past day during opening hours would stop the desk.
4. **Cash Handover counts, not assumes.** The amount box starts empty, so the Receptionist types what she actually counted out. Handing over less than the Sales Cash that should be in the shop needs a reason, on screen and in the API (`note_required`), so a gap like Nov 9's is explained when it happens. The owner still confirms what they received separately.
5. **Nov 9**: superseded by the Pick-up list above, which has the figures as they stand.
6. **Where supply orders go** (explained, no change): paying for supplies is a Purchase Order, received into Storage, which records the Expense; a plain Expense is for things that aren't stock. Shop requests are answered from Inventory -> Requests (move from Storage); when Storage is short, the Super Admin raises a Purchase Order separately.
7. **A duplicate Sale was voided on production** (Nov 9: one Guest recorded under two Therapists). Local one-off script `scripts/one-off/void-sale.mjs <guest> <therapist> [--apply]` (git-excluded): lists the Guest's paid Sales, voids exactly one, cancels its Booking, frees a redeemed Voucher, lowers a closed day's expected cash/GCash, and logs `sale.void`. `SPA_LOCAL=<folder>` runs it against a local copy. Also `node scripts/one-off/purge.mjs promo-check` shows Nov 9's Sales, Promos and start-time corrections (read-only).
8. **Correct start time didn't give Happy Hours at exactly 6:00pm**, because the Promo's end was exclusive. That is 16.9.

**16.9 Happy Hours includes its end time** (branch `cr-6`, no migration)

1. A Service starting exactly at a Promo's end time gets it: Happy Hours to 6:00pm covers a 6:00pm start, 6:01pm doesn't. One comparison in `promoProblem` (`packages/domain/src/catalogue.ts`), so checkout and Correct sales both follow.
2. Settings -> Promos says the end is inclusive; the Price List says "starts from X to Y". `GLOSSARY.md` Happy Hours updated.
3. Why: two Nov 9 Guests who started at 6:00pm paid the discounted price; correcting their start time to 6:00pm still priced them in full.

## 19. Phase 17: owner's sixth batch of change requests (branch `cr-6`)

Grilled with the owner on 2026-11-11 (two rounds). Built on `cr-6` on top of 16.9, which ships with it. Vocabulary in `GLOSSARY.md`: Cash Handover and Petty Cash Top-up updated; new Laundry and Laundry Breakdown; Catch-up Day and Guest Record extended. Migration 0035 (`cash_outs.breakdown_json`, and an `app_meta` marker for the Guest name tidy). **Next migration is 0036.**

**Status:** merged (`main` `6589b83`) and deployed, with migration `0035_laundry_breakdown`. **Before (2026-11-11):** built, not committed. 480 tests pass (259 domain, 221 API). Typecheck, lint and build pass. Tried in a browser on a scratch copy of the local database: Nov 2-8 Edit and "Add service for this guest", Correct service, the Payments report and its filters, Sales per therapist opened straight after Daily sales, the Wednesday banner and the Laundry form.

**17.1 Happy Hours at 6:00pm** is 16.9, unchanged; it ships in this batch.

**17.2 Guest names are capitalized** (`properName`): every word capitalized, a possessive kept lower ("Rosa's Husband"), a suffix like III in capitals. Applied to Guest Records, the name on Bookings and Voucher buyers when saved. Names saved before are tidied once: migration 0035 sets `app_meta.guest_names = 'to_tidy'`, and the API's first request afterwards capitalizes them, logs `guest.names_capitalized` and sets it to `done`.

**17.3 Nov 2-8 entry**
1. Each sale line takes an optional Guest name from the paper record (no Guest Record is made).
2. "Add service for this guest" starts the form at the time that Service ended, with the same Guest, Therapist and Payment Method; Senior/PWD carries over. Each Service is its own line and price.
3. "Edit" changes any of time, Guest, Service, Therapist, Discount and Payment Method; GCash needs no reference ("Not recorded"). The line is entered again by the same rules (`PUT /catch-up/:date/sales/:id`), so price and Commission follow; if that is refused, the old line is put back. Audit `catch_up.sale_edit`.
4. Adding, editing or removing a line is refused once that Therapist's Payroll for the week is approved or released.

**17.4 12-hour time everywhere.** A shared hour / minute / AM-PM picker (`UI/src/components/TimeInput.tsx`) replaces every time and date-time box, so entry looks the same on every device. Times shown on the Nov 2-8 page are 12-hour like the rest.

**17.5 Sales per therapist chart.** On first open it kept the previous report's rows (Daily sales) while loading; those rows have no name, so React reused one bar and left it behind with a day's sales on it. The report query now keeps only the same report's figures while loading, and bars are keyed by position.

**17.6 Payments report** (`payments`; Vouchers used added in §49): one line per payment, Services and Vouchers, with date and time, Guest (Walk-in guest if none), what it paid for, Cash or GCash, amount, and the GCash reference. A split bill is two lines. Nov 2-8 lines show when the Service ended. Filters: From/To, Guest (contains), Payment. Totals for Cash, GCash and both. Super Admin and Receptionist any dates; Reliever today only.

**17.7 Correct service** on Correct sales (`POST /sales/correct-service`, Super Admin): same start, the new Service's length and price; Senior/PWD and Complimentary kept, a Promo kept as sold while the Sale still qualifies (§46); Commission follows the new Service. The difference moves the cash payment and a closed day's expected cash, like Correct start time. Refused for a Voucher sale, a sale with Top-ups, or once that week's Payroll is approved. Audit `sale.correct_service`.

**17.8 Hand over banner by weekday** (`handoverReminder`). Thursday and Friday hold. Saturday turns red once last week's Therapist Payroll is released, Laundry is paid that week and petty cash is back at ₱800. Sunday to Wednesday are red whenever there is Sales Cash, with no Payroll check, so a handover can happen several times a week. A Reliever is unchanged. The Petty Cash Top-up moves from Sunday/Monday to Saturday.

**17.9 Laundry Breakdown.** The Receptionist's Laundry Cash-out is rows of date and amount due; the total is added up, never typed (the API refuses a typed amount). Dates within the 14 days up to today, each once; a day already in an earlier Laundry payment is a warning only. Still one Cash-out from Sales Cash dated the day paid. The breakdown shows on the Cash-out list, the Expenses page and the Expenses report's "Days paid for" column. Older Laundry, Nov 2-8 Expenses and the Super Admin's Expenses keep a single amount.

**Also fixed on the way:** the Correct sales page's boxes lost their styling when given a width; they are wrapped instead.

## 20. Happy Hours covers up to 2 hours of Swedish (`cr-7`, merged)

Asked by the owner on 2026-11-11, after `cr-6` was merged. Merged as `cr-7` (`main` `e30f9c4`) and deployed. No migration.

1. A Promo covers its Service and one more full hour of Top-ups (the first two 30-minute steps). The start of the Service decides it for the whole: a 2-hour Swedish started at 5:30pm gets 10% off both hours, though the second runs past 6:00pm.
2. A half hour, or time past 2 hours, pays full price. Swedish at ₱500 with Happy Hours: 1 hour ₱450, 1.5 hours ₱700, 2 hours ₱900, 2.5 hours ₱1,150, 3 hours ₱1,400.
3. Time added while the Service is under way counts the same as time booked upfront.
4. Senior/PWD still take 20% off the whole bill instead; Commission is still on the full price.
5. `quoteSale` takes each Top-up step's price (`topUpSteps`); `promoCoveredTopUps` in `packages/domain/src/pricing.ts`. Correct start time re-prices by the same rule.

## 21. The desk picks the Room (branch `cr-8`)

Asked by the owner on 2026-11-11: a Guest may prefer a certain Room, and the shop wants a record of the Room in case an item is lost. No migration: every Booking already keeps its `room_id`.

1. **New walk-in, Start now:** a required Room box listing only free Rooms (occupied ones are not shown); the Flex Room asks floor bed or, for foot services, recliner. The Service starts there with the next therapist. If no therapist is free, the Start dialog opens with that Room kept.
2. **Start dialog:** the therapist is still suggested; the Room is no longer filled in, the desk picks it from the free ones.
3. **Scheduled bookings** have no Room option and nothing is held; the Room is picked when the Service starts.
4. **Where the Room shows:** the Front Desk's Finished list, the Guest's visit history (now with the time too), a Room column in the Therapist Sales report, and the Correct sales page.
5. **Correct room** (Correct sales, Super Admin, `POST /sales/correct-room`): records the Room a finished Service was really in, with a reason; refused if another Guest was in that Room at the time. Nothing is re-priced. Audit `booking.correct_room`.

## 22. Pag-IBIG on the maximum and the Government Deduction Refund (branch `cr-8`)

Agreed with the owner on 2026-11-12 after a grilling on weekly Government Deductions. Vocabulary: Government Deductions, Government Deduction Refund (`GLOSSARY.md`). Decision: ADR 0010. Migration `0036_deduction_refunds`; next is 0037.

1. **Monthly split stays.** Each month's employee share is split evenly over the Pay Weeks ending in that month (Sundays for Therapists, Saturdays for the Receptionist), so a month withholds exactly what is remitted. A five-week month therefore takes less per week than a four-week month.
2. **Pag-IBIG on the maximum, shop-wide.** New rate setting `pagibig.atMaximum` (Settings → Pay, a checkbox under the SSS, PhilHealth and Pag-IBIG rates), on by default: the employee and employer Pag-IBIG shares use the maximum fund salary for everyone, whatever their salary basis. Rates saved before the setting existed get the default through `withDefaultRates`, so no data change is needed. The employer contributions draft follows.
3. **Government Deduction Refund**, one time, for January to November 2026 (2025 is closed). Per person: what was charged (taken or deferred) less the true employee share for the months the shop remitted, entered by agency (signed; an agency taken short is negative). Never below zero.
   - Table `deduction_refunds` (one per staff member: Pay Week, SSS, PhilHealth, Pag-IBIG, applied, cash, Adjustment id). `deduction_ledger` gains the entry `refund`, which lowers the balance and clears the oldest weeks first, like any payment.
   - `refundSplit` (domain): the refund first comes off the Deferred Deductions balance; the rest is cash, added to the chosen Payroll as an Adjustment labelled "Government Deduction Refund" (reason holds the agency figures). The Receptionist has no balance, so hers is all cash.
   - Routes (Super Admin only): `GET /deduction-refunds`, `POST /deduction-refunds`, `DELETE /deduction-refunds/:staffId`. Refused for an approved or released Payroll's week; the refund's Adjustment can't be removed from the Payslip, only with the refund. Audit `deduction_refund.set` / `deduction_refund.remove`.
   - UI: a "Government Deduction Refund" card under Payroll → Deferred Deductions, with a live preview of what comes off the balance, the cash and what is still owed; the Payslip shows the refund by agency, what came off Deferred Deductions and what is paid.
4. **Owner steps before the December Payroll:** on Deferred Deductions, click off any opening week the shop did not remit, then enter each person's refund on the first December Payroll, before the Year-end Bonus takes Deferred Deductions. The per-person figures are kept outside the repo.

## 23. Therapist Commission report (branch `cr-8`)

Asked by the owner on 2026-11-12: the **Therapist Sales** report (`therapist-detail`) is now called **Therapist Commission**, and it always opens on today, also for the Super Admin and when picked from the report list. Other reports keep their defaults.

## 24. Refund reminder and to-do list (branch `cr-8`)

Asked by the owner on 2026-11-12: a reminder two weeks before the Government Deduction Refund is paid, with a detailed to-do list, kept up until the Payroll carrying the refund is released. No migration.

1. **Payout date** on the refund card (Payroll → Deferred Deductions), default Sat 2026-12-12: the release of the Therapists' first December Payroll (week of Nov 30 – Dec 6). Stored in `pay_rules` as `deduction_refund_plan` (`payoutDate`, ticked steps); `PUT /deduction-refunds/plan`, Super Admin only.
2. **To-do list** (`REFUND_STEPS`, `refundChecklist` in `packages/domain/src/refund.ts`): approve the last November Payrolls (ticks itself), remove opening weeks not remitted, check the Receptionist's January–February remittances, recompute each refund by agency, enter every refund (shows "n of m entered"; ticks itself when everyone has one), approve the payout week's Payrolls and release them (both tick themselves). Manual steps have a Done box.
3. **Reminder** in the Super Admin's Needs Attention (`deduction-refund`, link `/payroll?tab=deferred`) from 14 days before the payout date until every Payroll carrying a refund is released, even past the date; urgent from 3 days before. It shows steps done, days to payout and the next step. The Payroll page now opens on a tab named in `?tab=`.

## 25. "To receive" banner on the Front Desk (branch `cr-8`)

Asked by the owner on 2026-11-12: the desk had no sign that something was sent for Receiving. `GET /front-desk` now returns `toReceive` (Turnovers and Voucher card ranges not yet received), and the Front Desk shows a banner under the cash reminder, e.g. "2 deliveries to receive · 1 voucher range to receive", naming up to three items, with **Receive items** (Inventory, Stock tab) and **Receive vouchers** (Vouchers page) buttons. It shows to whoever can receive each kind and goes once everything is received; the board refreshes every 15 seconds. No migration.

## 26. Current status and cr-9 (branch `cr-9`)

**Status:** `cr-9` is merged (`main` `e41a922`) and deployed. **Before (2026-11-14):** `cr-8` (§21–§25) is merged to `main` (`f9fa078`) and deployed: production health reports `0036_deduction_refunds`. `cr-9` (items 1–6 below) is pushed to GitHub, not merged or deployed; it carries migration `0037_payroll_releases`, so the next one is 0038. 271 domain and 231 API tests pass; typecheck and lint are clean.

**Built on `cr-9` so far:**

1. **Dashboard month and year picker** (asked 2026-11-12, after the 2026 workbooks were uploaded and the Dashboard only offered October and November). The two-button switch is replaced by a Month and a Year box: any month from January 2026 (`FIRST_YEAR` in `UI/src/pages/DashboardPage.tsx`) up to this month; future months are greyed out, and picking a year that would land in the future falls back to this month. It opens on the current month and year, and a "This month" link appears when another month is shown. No API change: `GET /dashboard?month=` already took any month. Months before Go-live show their Daily Summaries in the daily chart and their monthly records in the totals. No migration.
2. **Draft payrolls reminder** (asked 2026-11-13). Needs Attention item `draft-payrolls`: every Payroll still in draft for a Pay Week that has ended, e.g. "Approve 4 payrolls still in draft · Therapists · 2 weeks, oldest the week of Nov 2", linking to the oldest week. Urgent once the oldest has been waiting more than 7 days past its week's end. Weeks that ended before Go-live are left out (paid outside the system). Goes once every one is approved. No migration.
3. **Releasing pay in parts** (asked 2026-11-14): the Receptionist hands Therapists their pay as Sales Cash allows, some today and the rest tomorrow. Migration `0037_payroll_releases` (table `payroll_releases`: Payroll, amount, Business Day, the Sales Cash transfer when paid from the shop). `POST /payrolls/:id/releases {amount, fromShopCash}` hands over a part (refused above what is left); `POST /payrolls/:id/release` is now "Paid in full" and hands over whatever is left; the part that reaches net pay releases the Payroll and repays its CA deduction. Each part from the shop's cash leaves Sales Cash that day, so Day Close counts stay right. A Payroll with money handed over can't go back to draft. Weekly payroll table: a Released column, "Part released" / "Fully released" badges, "Hand over part" and "Paid in full" on each approved row, and "N of M fully released · ₱X still to be released"; the Payslip page lists each part. Glossary: Release.
4. **No Cash Advance while a payroll is unreleased** (asked 2026-11-14, to avoid mixing up a CA with a Release): a Therapist with an approved payroll that is not fully released can't take a Cash Advance, not even with the Super Admin's override (409 `payroll_unreleased`, pointing to Hand over part). Cash Advances open again once that payroll is fully released. `GET /cash-advances/balances` sends `unreleased` ({payrollId, weekStart, left}); the Cash Advances tab shows it and swaps Give CA for a link to the payroll (Hand over part, or Mark paid in full when nothing is left). Drafts don't block. The Receptionist's own CAs are unchanged.
5. **A Cash Advance only out of a computed payroll** (asked 2026-11-14: a Therapist can only advance what they have earned). A Therapist's CA now needs last week's payroll generated and still a draft; it is capped at that payroll's net pay as before. Before it is generated, and from its approval until the next week's payroll is generated (the Monday after that week ends), there is no CA, for the Super Admin too (409 `no_payroll`). This replaces the old rule that, once last week was approved, a CA counted against this week's earnings so far. `cap` in `GET /cash-advances/balances` gains `open`, `reason` (`not_generated` / `approved`), `nextWeek` and `nextFrom`; the Cash Advances tab says when the next CA is possible and greys out Give CA.
6. **Clock-in Screen message** (asked 2026-11-14): no pay figures any more. After a clock-in or clock-out everyone sees the time recorded and a random greeting by the name they go by, e.g. "You clocked in at 1:35 PM." / "Welcome, Ana! Let's make today wonderful!" or "You clocked out at 11:00 PM." / "Thank you for today, Ana! Take care and see you next shift!", for 6 seconds. Eight welcomes and eight goodbyes in `UI/src/pages/ClockInPage.tsx`. `POST /clock/punch` no longer sends `earnings`. The birthday card is unchanged.

**Pick up here, in order:**

1. **Done by 2026-11-16:** `cr-9` merged to `main` (`e41a922`) and deployed, health `0037_payroll_releases`. Owner opened the PR from `cr-9` to `main` and merged; migration 0037 runs on deploy (health should then report `0037_payroll_releases`). Then continue with the next batch on a new branch, or on `cr-9` if it is not merged yet.
   - After deploy, tell the Receptionist: money for a Therapist goes out with **Hand over part** / **Paid in full** on the approved payroll; a Cash Advance only exists while last week's payroll is generated and still a draft.
   - A ₱0 net payroll still needs **Paid in full** once, or that Therapist's Cash Advances stay closed.
   - Leftover local test drafts (Receptionist weeks of Aug 16, Aug 23, Oct 18, Oct 25) are only in the owner's local database; the draft reminder ignores weeks before Go-live.
2. **Government Deduction Refund** (§22, §24), before the first December Payroll. The reminder shows in Needs Attention from Sat 2026-11-28; payout date defaults to Sat 2026-12-12.
   - After the last November Payrolls (Therapists' week of Nov 23, Receptionist's week of Nov 22) are approved, recompute each person's refund by agency from the updated workbooks. The per-person figures and how they were worked out are in the local `docs/HANDOFF.md`, never in the repo.
   - Owner removes the unremitted opening weeks on Deferred Deductions, then enters each refund on the payout week.
3. **Refund figures shift with the Pag-IBIG change:** November weeks regenerated after `cr-8` take the higher Pag-IBIG share, so the November part of each Therapist's refund changes. Use the actual payrolls when recomputing; the figures are in the local `docs/HANDOFF.md`.
4. **Offered, not yet asked for:** showing the Receptionist's Past Payslips on the Payroll page's pre-Go-live weeks (owner declined for now on 2026-11-12; they stay on the Backfill page and in her My Pay).

## 27. Remove added time (`cr-10`, merged) and petty cash top-up any day (`cr-11`)

**Status:** `cr-10` and `cr-11` are merged (`main` `f9f1fea`, `cbd56fb`) and deployed. **Before (2026-11-16):** `cr-10` (items 1-6, Remove added time) is merged to `main` (`d6df8b5`, plan `f9f1fea`). `cr-11` holds item 7 (petty cash top-up any day), pushed, not merged or deployed. Neither has a migration, so the next is still 0038. 270 domain and 232 API tests pass (one Saturday-only domain test removed); typecheck, lint and build are clean.

**Pick up here, in order:**

1. Owner opens the PR from `cr-11` to `main` and merges (petty cash top-up any day). Health stays `0037_payroll_releases`. Once deployed, tell the Receptionist the amber **Top up petty cash** button shows on the Front Desk any day petty cash is below ₱800.
2. **Fix the Nov 15 service** entered as 3 hours: Correct sales, day 2026-11-15, Remove added time 1 hr with a reason. Then Correct count if the drawer held what the Guest really paid. Do it before approving that Therapist's payroll for the week of Nov 9, which is refused once approved.
3. Still open from §26: after deploy of `cr-9`, tell the Receptionist about Hand over part / Paid in full and that a Therapist's Cash Advance needs last week's payroll generated and still a draft; a ₱0 net payroll still needs Paid in full once.
4. Still open from §26: the Government Deduction Refund before the first December Payroll (reminder from Sat 2026-11-28, payout default Sat 2026-12-12), recomputed from the actual November payrolls; figures only in the local `docs/HANDOFF.md`.
5. **Skipping a Receptionist CA repayment for one week** (asked 2026-11-16, no change needed): on her draft payslip, set "CA Repayment this week" to 0 and Save, then approve. The balance stays; the standing amount under Cash Advances is untouched.
6. **Offered, not yet asked for:** the Receptionist's Past Payslips on pre-Go-live payroll weeks (declined for now); an "Order" button on Shop requests; a reload prompt for tabs left open across a deploy.

Asked 2026-11-16: a Receptionist entered 3 hours for a Service the Guest had for 2. Correct sales refused it ("has added time: void and check out again"), and voiding would not have helped: Top-ups belong to the Booking, so checking out again charges them again, and voiding needs the day reopened. No migration; the next is still 0038.

1. **Correct sales -> Remove added time** (Super Admin, `day.reopen`), shown on a finished Service that has Top-ups: pick how much to remove in 30-minute steps (up to all of it) and give a reason. `POST /sales/remove-added-time {bookingId, minutes, reason}`.
2. The latest steps go first. The steps that stay are priced again per massage (`topUpStepPrices`), so two halves left still make a full hour and an odd half-hour costs a half-hour. The Booking's length shrinks, and its end comes back if it ran past the shorter length.
3. The Sale is priced again by the checkout rules with the Top-ups that stay: Senior/PWD and Complimentary kept, a Promo checked again. Commission follows. The difference comes off the cash payment (else the first), and on a closed day expected cash and variance follow; what was counted stays, so correct the count if the drawer matched what was really paid. Audit log `sale.remove_added_time` with the steps removed.
4. Refused for a Voucher sale (`voucher_sale`), and once that Therapist's Payroll for the week is approved (`payroll_locked`, shared with Correct service as `payrollLocked`). `price()` takes the Top-up prices that stay when correcting.
5. Correct service on a sale with added time now says to remove the added time first. `GET /sales/day-detail` sends `addedMin` per Service; the page shows "+ 1 hr added" beside the Service.
6. Tests: 271 domain, 232 API pass; typecheck, lint and build clean. Checked in a browser on a scratch copy: 2 hours added on a closed day, 1 hour removed -> 7:00-9:00 PM, ₱1,000, expected ₱1,000 against ₱1,500 counted.

7. **Petty cash top-up any day** (branch `cr-11`; asked 2026-11-16: the Receptionist forgets the Saturday top-up). `GET /cash/summary` sends `topUpDue` whenever petty cash is below ₱800, not only on Saturday, so the Front Desk banner shows **Top up petty cash ₱X** every day until it is done, now as an amber button. Wording on the banner and the Cash page follows; `isTopUpDay` is gone from the domain. `POST /cash/petty-topups` already allowed any day and still refuses more than brings the fund back to ₱800. The Saturday handover reminder is unchanged: it still waits for petty cash to be full. No migration.
8. Not handled: a Voucher sale with added time (refused), and an Added Service that started at the old end time with the same Therapist (left as it is).


## 28. Pages fit the screen, and no early Year-end Bonus payout (`cr-12`)

Asked 2026-11-18. The owner, on a laptop at 80% Chrome zoom, sees every page cut on the right (Inventory, Front Desk, ...). The menu is a fixed 240px column, and tab bars, box headers and row buttons never wrap, so they push past the right edge. The Stock table's own sideways scrollbar sits at the bottom of the whole list, where nobody sees it.

Agreed with the owner:

1. **The menu folds below 1280px wide** into a top bar with the brand and a **Menu** button (it carries the Needs Attention count). The button slides the full menu in from the left; picking a page or tapping outside closes it. At 1280px and wider the sidebar is as before.
2. **Nothing scrolls inside its own box.** On a laptop every page fits with no sideways scrolling. Where a table truly can't fit (a phone), the whole page scrolls sideways, so the scrollbar is always at the bottom of the window. The inner `overflow-x-auto` boxes go.
3. **Rows wrap, neatly**: tab bars, the buttons in a box header, page headers and filter rows go onto a second line when they don't fit, aligned and evenly spaced.
4. **Row buttons stack** inside the last column (Use / Discard over Send, and the like) when the table is short of room.
5. Checked at 1280px (sidebar shown), 1024px (folded) and a phone, on every page in the menu.
6. **Year-end Bonus: no Mark paid before December.** Marking the first one paid fixes the cut-off, so paying in November would end the 2026 bonus at a November week and push the rest into next year. `POST /bonuses/:id/paid` refuses a Year-end Bonus whose period ends before December 1 of its year (`too_early`): "Compute again after the cut-off week." 13th Month Pay is unchanged.
7. Not changed (answered): computing December pay now is a preview. It covers commission to the last finished Pay Week (Nov 15 today) and approved Receptionist payrolls so far, so December's figures will be higher; Recompute replaces every unpaid line. The Receptionist cannot see either: the December pay, Totals and Deferred Deductions tabs, Finance and `GET /bonuses` are Super Admin only, and My Pay shows no bonus. No projected estimate.

**As built (uncommitted on `cr-12`, no migration; next is still 0038):**

- `Layout`: below `xl` a sticky top bar (brand, **Menu** with the Needs Attention count); the sidebar slides in over a dimmed page and closes on any navigation, a tap outside or Escape. Page margins are 16px below `2xl`, 32px from 1536px. The page body is `min-w-fit`, so a page that truly can't fit widens the whole page instead of spilling out of its boxes.
- Every `overflow-x-auto` box is gone (14, including the Heatmap). Tab bars, box headers (`Card`) and button groups wrap; `Card` padding is 16px below `2xl`.
- Reports: below 1536px the report list is a row of buttons above the report (descriptions as tooltips). Report tables have tighter cells; tables of 10 or more columns use small type, no letter spacing on headers, and only money columns refuse to wrap. Fixed in passing: the totals row showed "Invalid Date" when the first column is a date.
- December pay: `yearEndBonusPayable(year, periodEnd)` in the domain. A Year-end Bonus whose period ends before December shows **Preview** instead of Mark paid, the card says so, and the API refuses with `too_early`.
- Checked in a browser on a scratch copy of the local data: all 27 menu pages and tabs, and every report over Jan 1 to Nov 18, fit with no sideways scroll at 1280px (sidebar) and 1024px (folded). On a 375px phone the pages without wide tables fit; Stock, Reports, Settings, Users, Paper backup, Front Desk, Guests, Time Records and Price List scroll the whole page sideways, as agreed.
- Tests: 271 domain, 233 API pass (new: payable only from December; refused `too_early`; existing pay tests move the period into December first). Typecheck, lint and build clean.

## 29. Pages scale with the window, avatar, newest spending first, stock filter, pay not from the shop (`cr-13`)

**Status (2026-12-08):** `cr-13` is merged (`main` `f70fca7`) and deployed; see §30 for what came after.

**Status (2026-11-23):** `cr-11` and `cr-12` (§27 item 7, §28) are merged to `main` (`ba584a9`) and deployed: production health reports `0037_payroll_releases`. `cr-13` (items 1–8 below) is pushed, not merged or deployed. No migration, so the next is still 0038. 271 domain and 236 API tests pass; typecheck, lint and build are clean.

**Pick up here, in order:**

1. **Maximize Chrome on the 1920×1080 monitor** (double-click the title bar or Win + ↑) and reload. The right edge and the menu's Log out should show with no code change; if not, compare `innerWidth` in the Chrome console with the monitor width (it was 1937 on a 1920 monitor).
2. Owner opens the PR from `cr-13` to `main` and merges. Health stays `0037_payroll_releases`. Then check: Inventory → Stock opens on **With stock in storage**, A–Z; Expenses → Spending lists newest first, 15 per section; the avatar shows beside the name.
3. **Correct the Nov 23 payroll release** (item 8): after the merge, open that payslip from Payroll, click **Not from the shop’s cash** on the Nov 23 release and give the reason (paid from the handover cash). Sales Cash on the Cash page should go from −₱2,431.57 back to ₱900.00, or that day's expected cash and variance follow if it is already closed.
4. Still open from §27, if not done yet: the Nov 15 service entered as 3 hours (Correct sales → Remove added time 1 hr), before that Therapist's week of Nov 9 payroll is approved.
5. Still open from §26: tell the Receptionist about Hand over part / Paid in full and the Therapist Cash Advance rule; the Government Deduction Refund before the first December Payroll (reminder from Sat 2026-11-28, payout default Sat 2026-12-12), recomputed from the actual November payrolls; figures only in the local `docs/HANDOFF.md`.
6. **Offered, not yet asked for:** the Receptionist's Past Payslips on pre-Go-live payroll weeks (declined for now); an "Order" button on Shop requests; a reload prompt for tabs left open across a deploy.

Asked 2026-11-23, after cr-12 was merged and deployed. The owner still saw the right side of every page cut on a 1920×1080 monitor, and had to scroll to reach their name and Log out in the menu.

**What the cut was:** a console check on the live Expenses page gave a window of 1937px, the page exactly 1937px wide, the menu 240px and the page body 1633px, all as designed. Nothing spilled sideways inside Chrome; the Chrome window itself was wider than the 1920px monitor, and its bottom sat behind the taskbar. Fix on the owner's side: maximize Chrome (double-click the title bar or Win + ↑). cr-12's page wrapper was not the cause and stays.

Agreed with the owner:

1. **Pages scale with the window.** From 1600px wide pages are today's size; between 1280px and 1600px everything sized in rem shrinks smoothly to 87.5% at 1280px. Below 1280px (folded menu) sizes stay full and rows wrap as in §28. Window height does not change the size.
2. **Name, role, Change password and Log out are always in view** at the bottom of the menu at any window height, phone included; only the list of pages scrolls.
3. **Default avatar:** one hand-drawn colored SVG (dark shoulder-length hair, teal top with a white collar, light-blue circle) for every login, 36px, left of the name in the menu. No upload.
4. **Spending tab:** Expenses, Cash-outs and Inventory purchases each list newest first (by the spending date; the latest entered first on the same date), the newest 15 of the month with **Show all (N)**. Month totals still count everything.
5. **Every Cash-out shows its business day** and where the money came from ("from Petty Cash Fund" / "from Sales Cash"). Laundry keeps its days underneath.
6. **"Drawer" retired from the tab** (the glossary avoids it): "Drawer Cash-outs" is **Cash-outs**, purchases paid at the Front Desk say which fund paid them instead of "from drawer", and By category says "Cash-out: …".
7. **Inventory → Stock filter by where the stock is** (asked the same day): **With stock in storage** (the default), **With stock at the shop**, or **All items**, beside the kind filter. The list is in alphabetical order. The "Only low at the shop" count follows both filters, so it matches what ticking it lists.
8. **Pay released from the shop's cash can't exceed it, and can be corrected** (asked the same day). On Nov 23 the shop held ₱900 after the handover, and a payroll released from the payslip page went out "from the shop's cash", which the payslip offered no way to untick. Sales Cash showed −₱2,431.57. Now a release (part or in full) from the shop's cash is refused when it is more than the Sales Cash the shop should hold, as a Cash Handover already is, and the payslip has the **Paid from shop cash** box the Payroll list has. The Super Admin can mark an earlier release **Not from the shop's cash** with a reason: Sales Cash gets it back, and on a closed day the expected cash and variance follow (the count stays). The petty cash figure that day (₱655) was right: two petty cash Cash-outs after the ₱287 top-up.

**As built (no migration; next is still 0038):**

- `UI/src/index.css`: root font size `calc(14px + 2 * (100vw - 1280px) / 320)` between 80rem and 100rem. Breakpoints are unaffected (media queries use the browser's 16px).
- `Layout`: the menu is `h-dvh` (on phones `100vh` is taller than what shows); the account block holds `DefaultAvatar` (`UI/src/components/Avatar.tsx`).
- `GET /expenses?month=` returns each list newest first and each purchase's `paidFrom` (`sales` | `petty` | null, from its Cash-out). `fromDrawer` stays for older callers.
- Fixed in passing: a purchase with no vendor showed "· ·".
- Payroll release: `shopCashShort` refuses `more_than_in_shop` on `POST /payrolls/:id/release` and `/releases` when paid from shop cash. `POST /payroll-releases/:id/not-from-shop {reason}` (`day.reopen`) clears the release's `cash_transfer_id`, deletes that Sales Cash movement, moves a closed day's expected cash and variance, and logs `payroll.release_not_from_shop`. Releases now carry their `id`. Payroll tests start with an opening Sales Cash so pay from the shop goes through.
- `StockTab`: `WHERE` filter (storage / shop / all) and a name sort on the Stock list only; dialogs keep the Settings order. "No items match these filters." when nothing is left. Checked on the scratch copy: storage shows only items with storage, the shop view only items at the shop.
- Checked on a scratch copy: no sideways scroll on all 15 menu pages at 1280, 1440 and 1920px (root 14, 15, 16px); Log out in view at 1280×560 while scrolled, and in the phone menu; 18 expenses and 17 Cash-outs show 15 with Show all.
- Tests: 271 domain, 234 API pass (new: each section newest first, latest entry first on a day; `paidFrom`). Typecheck, lint and build clean.

## 30. Daily sales as cash flow, column definitions, Senior/PWD guests, Payroll per person, Cash tab, hidden pages (`cr-14`)

**Status (2026-12-08):** `cr-14` (items 1–8 below) is merged (`main` `2f420cc`) and deployed; CI, Deploy API and Deploy UI succeeded and health reports `0037_payroll_releases`. See §31 for what came after. No migration, so the next is still 0038. 274 domain and 240 API tests pass; typecheck, lint and build are clean.

**Pick up here, in order:**

1. Owner opens the PR from `cr-14` to `main` and merges. Health stays `0037_payroll_releases`.
2. Then check on the live site: Reports → Daily sales for this month (Cash to hand over on the last day matches the Cash page's "Sales cash in the shop"), Guests per day (Senior Citizen, PWD), Payroll for last month (one line per person); Cash tab (7 days, amber Handovers to confirm, both Pay weeks); Settings → Hidden pages opens each page.
3. Still open from §29 items 3–6 if not done yet.

Asked 2026-12-08, grilled with the owner in four rounds.

**Answered without a change:**

- **Payments total cash ₱5,000 but the handover asked for ₱5,500.** The Payments report adds the cash received in its dates; the handover asks for all Sales Cash the shop should hold, which runs on from the last Day Close count. The owner confirmed a Day Close was counted ₱500 over, so the ₱500 was really in the shop. No fix. The new Daily sales column (item 2) now shows this day by day.

Agreed with the owner:

1. **Column definitions on reports.** Each column can carry a plain definition, written for a new user: a hover tooltip on the header, a list under the table (always visible), and lines under the data in Excel and CSV downloads. Daily sales, Guests per day (Senior, PWD) and Payroll have them.
2. **Daily sales is cash flow.** Columns: Business Day · Guests · Discounts & FOCs · Services paid · Vouchers sold · GCash in · Cash in · Paid out of cash · Handed over · Cash to hand over.
   - **Paid out of cash**: Cash-outs from Sales Cash (Laundry, Cash Advances, On-call pay, Relief pay) plus Payroll paid from the shop and Petty Cash Top-ups. Spending from the Petty Cash Fund is left out; the Top-up already counts it. The old Cash-outs column counted both.
   - **Handed over**: Cash Handovers recorded that day.
   - **Cash to hand over**: Sales Cash in the shop at that day's close, the same running count as Day Close and the Cash page (ADR 0003): an opening count restarts it, a Day Close count replaces the expected amount. The total line shows the last day's, not a sum.
   - Removed: Regular Price (Discounts and Services paid already give it), Detail (it only ever said "Summary only"), Turned away, Commission (not a cash movement) and the Owner's Set-aside.
   - Days before go-live (Daily Summaries) show — in the three cash columns: there is no count to run on.
   - Nov 2–8 (Catch-up Days) were closed without a count and no handovers were recorded, so their Cash to hand over climbs through that week until the Nov 9 opening count. True to the records; left as is.
3. **Guests per day: Senior Citizen and PWD** columns, counting people, not Services: distinct ID numbers per day (case and spaces ignored); a sale with no ID counts as one. "Guests served" still counts Services.
4. **Payroll report: one line per person.** Pay Weeks count in the month they **end** in, the month their Government Deductions are split over, so a month's report holds that month's share (Payroll Totals still uses the middle day). Columns: Name · Role · Weeks · Gross · SSS · PHIC · Pag-IBIG · Deferred · CA deducted · Net pay · Paid · Still to pay. SSS, PHIC and Pag-IBIG are the full employee share; Deferred is `gov_deferred − gov_collected` (minus when earlier deferrals were taken back). Paid counts part Releases. Not Enrolled staff show with zeros. The owner uses it for the monthly SSS/PHIC/Pag-IBIG list for the bookkeeper; employer share and member numbers were left out for a later Benefits list.
5. **Cash tab history opens on the last 7 days** (was 60).
6. **"Handovers to confirm (n)"** replaces "Waiting for the owner": top of the Cash page, amber border and background. The Receptionist's badge, the history and the Front Desk say **Waiting for confirmation**.
7. **Pay week card shows both Pay Weeks.** It only checked the Therapists' payroll, so paying the Receptionist her Nov 29 – Dec 5 week never showed. Now two lines: Therapists (week of …) paid / not all paid, Receptionist (week of …) paid / not paid. Paid means fully released. The Saturday handover reminder still waits only on the Therapists' payroll (the owner pays the Receptionist).
8. **Hidden pages.** Go-live, Nov 2–8 entry and This year's records leave the menu; **Settings → Hidden pages** (Super Admin) links each, with a line on what it is for. The pages and their addresses are unchanged.

**As built (no migration; next is still 0038):**

- Domain: `Column.definition` and `columnDefinitions()`; `toCsv` / `toXlsx` take `notes` written under the data after a blank row; `salesCashAtCloses(start, days)` runs Sales Cash day by day (opening, net, Day Close count).
- `API/src/modules/reports.ts`: `dailySales` rebuilt on grouped queries plus `salesCashAtStartOf(from)`, so a month is a fixed number of queries, not one set per day. New `dailyCosts()` gives the Dashboard per-day Commission, all Cash-outs and Rejects (with Daily Summaries), which it used to read from Daily sales. `guests` adds `senior` / `pwd` from `sales.discount_ref`. `payroll` selects `week_start` between `from − 6` and `to − 6` and sums per staff with `payroll_releases`.
- `GET /cash/summary` adds `receptionistPayWeek` and `receptionistPaid`.
- UI: `ReportsPage` header `title` and a `Definitions` list; `CashPage` (7 days, amber section first, two Pay week lines); `HiddenPagesSettings` at `/settings/hidden`; three entries removed from `Layout` NAV.
- Fixed in passing: the Happy Hours re-price test failed from Dec 1 because the seeded promo ends 2026-11-30; the test now extends it. The real promo is untouched.
- Checked in a browser on a scratch copy of the local database: all of the above, a ₱1,000 handover moving that day's Cash to hand over to ₱0 and matching the Cash page, and the Nov 2–8 entry opening from Hidden pages.
- Tests: 274 domain, 240 API pass (new: `salesCashAtCloses`; Daily sales cash columns and definitions; Senior/PWD people per day; Payroll per person by week end with a part Release; both Pay weeks on the summary). Typecheck, lint and build clean.

## 31. Cash sales since the last handover, short handovers in red, report filters, December pay breakdown, Users under Settings (`cr-15`)

**Status (2026-12-08):** `cr-15` (items 1–6 below) is merged (`main` `8f093c2`) and deployed; CI, Deploy API and Deploy UI succeeded. See §32 for what came after. No migration, so the next is still 0038. 274 domain and 247 API tests pass; typecheck, lint and build are clean.

**Pick up here:** owner opens the PR from `cr-15` and merges; then on the live site check that the Cash tab's lines under "Last handover" add up to "Sales cash in the shop", that Daily sales shows any short handover in red, the Payroll report's Staff filter and By month, Time Records over several days for one person, Payroll → December pay: the month columns add up to each total, a Cash Advance deduction on the 13th Month Pay, and Print / Print all; and that Users is now under Settings, with Settings last in the menu.

Asked 2026-12-08; agreed with the owner:

1. **Cash tab: how the Sales Cash built up since the last handover**, under "Last handover" in the Sales cash card: cash received per Business Day after the last handover was recorded, newest first (a day with a handover in the afternoon counts only its later sales). Then, only when not zero: **Left from before** (what the last handover left in the shop), **Paid out of it** (Cash-outs from Sales Cash, Payroll paid from the shop, Petty Cash Top-ups) and **Count difference** (Day Closes counted over or short since). The lines add up to "Sales cash in the shop". With no handover yet it runs from the latest opening count.
2. **Daily sales: a short handover in red.** A Handed over amount is red when a handover that day was less than the Sales Cash the shop held at that moment (the case where the Receptionist must give a reason). Pointing at it shows each short handover: amount, what was in the shop, and the reason. Several handovers in a day: red if any was short. The owner receiving a different amount (Over/Short) is not flagged here; the Cash tab history already shows it.
3. **Payroll report: Staff filter and By month** (asked the same day). A **Staff** list (everyone with a Payroll, former staff marked "(former)") narrows the report to one person. When the dates cover more than one month, a **By month** tick gives one line per person per month (the month the Pay Weeks end in, as before), with a subtotal after each month when more than one person is listed.
4. **Time Records: dates and staff** (asked the same day). The By day tab opens on today as before; **From** and **To** show any range (a Date column appears when it is more than one day) and **Staff** narrows it to one person. A **Today** button returns to today. With more than one entry a total line gives the entries and the hours of finished ones. New entries default to the last day shown.
5. **December pay: a breakdown and printed pages** (asked the same day). The Year-end Bonus table reads: Name, one column per month of the bonus period, Total commission, Bonus %, Bonus, Deferred weeks (the Pay Week numbers still owed), Deferred Deductions, Takes home. Commission counts in the month of the day the Service was done; weekly sheets from before Go-live count in the month of the week's middle day. The 13th Month Pay table reads: Name, one column per month of basic pay, Adjustment (when the basic pay before Go-live was set to a figure other than what the Past Payslips show), Total basic pay, 13th Month Pay, **Cash Advance deduction**, Takes home. The owner types the deduction, up to the Cash Advance still owed and the 13th Month Pay; computing again keeps it, and marking the pay paid records it as a Cash Advance repayment. **Print all** on each card and **Print** on each row give one portrait page per person: business name, title and period, the months in order, totals, deductions, Takes home, and a Received by / Date line to sign.
6. **Users under Settings** (asked the same day). Users is no longer a menu item: it is a **Users** tab in Settings, after Staff. **Settings** is the last menu item. The old address `/admin/users` (in approval emails already sent) opens the new tab.

**As built (no migration; next is still 0038):**

- `API/src/lib/sales-cash.ts`: `netSalesCashBefore(day, before)` (that day's cash in and out recorded before a moment) and `salesCashSince(after, inShop)` (cash per day after a moment, paid out, count difference, and `carried` as the remainder so the parts add up).
- `GET /cash/summary` adds `sinceHandover` (from the last handover's `created_at`, else the latest opening count; null if neither).
- `dailySales`: what the shop held at each handover = the day's starting Sales Cash (opening count, else the previous day's running figure) + `netSalesCashBefore`. A short one sets `handedOver:warn` on the row. Domain `warnKey(key)` names such keys; they are not columns, so downloads leave them out.
- UI: `ReportTable` shows a cell with a warning in red, bold, with the text as its tooltip; `CashPage` `SinceHandover` list.
- Checked in a browser on a scratch copy of the local database: a ₱600 handover against ₱1,000 in the shop shows red with "₱600.00 handed over; ₱1,000.00 was in the shop. Reason: …", and the Cash card shows Left from before ₱400.
- Payroll report: query `staff` (staff id) and `by=month`; By month adds a first Month column ("December 2026") and `withSubtotals` by month unless one person is chosen. The page loads the full staff list (`useStaff`, only on the Payroll report) and sends `by` only when From and To fall in different months.
- `GET /dtr` takes `from`, `to` (at most a year) and `staff` besides `day`, ordered by Business Day then clock-in; `useDtr(from, to, staffId)`. The staff list is the Clock-in list, so the Receptionist can filter too.
- December pay: `GET /bonuses/breakdown?year=` (Year-end Bonus people with `months`, `stale` when the months no longer add up to the computed basis, `deferredWeeks`; 13th Month Pay people with `months`, `adjustment`, `caBalance`). `PUT /bonuses/:id/deduction` sets a 13th Month Pay's Cash Advance deduction (Super Admin; at most the balance and the pay; refused once paid). For 13th Month Pay, Mark paid adds a `ca_ledger` repayment for the deduction and refuses when the balance has dropped below it; recomputing keeps an unpaid deduction (capped at the new amount). `bonuses.deduction` now means Deferred Deductions for a Year-end Bonus and a Cash Advance repayment for 13th Month Pay (column comment only). UI: `useBonusBreakdown`; `DecemberPay` print pages (`hidden print:block`, `break-after-page`), printing state reset on `afterprint`.
- Users: route `/settings/users` (still `users.manage`), `/admin/users` redirects to it; the Go-live checklist link and the new-user email point to the new address. `UsersPage` drops its own heading, since Settings carries one.
- Checked in a browser on a scratch copy: `/admin/users` lands on Settings → Users and the menu ends with Correct sales, Settings. Also the Year-end table's month columns and totals, a ₱1,000 Cash Advance deduction lowering Takes home, the printed page per person, and that a row's Print gives one page and Print all the whole card.
- Tests: 247 API pass (new: per-day cash since a handover adding up, then a short handover leaving `carried` and flagged on Daily sales with the reason; Payroll for one person, and by month with subtotals; Time Records over a range, everyone and one person; December pay months adding up and going stale, the opening basic pay spread with its adjustment, the Cash Advance deduction's limits, kept on recompute and repaid when paid, and refused when the balance dropped).

## 32. Production refused every read: D1 free-tier daily row limit (`cr-16`)

**Status (2026-12-09):** `cr-16` is merged (`main` `525f5a6`) and deployed; CI, Deploy DB and Deploy API succeeded and health reports `0038_hot_query_indexes`. The next migration is 0039. See §33 for what came after.

**Pick up here:** before merging, either the daily limit has reset (00:00 UTC, 08:00 Manila) or the account is on Workers Paid, since the migration itself has to read the tables. After deploy, health should report `0038_hot_query_indexes`; a day later `wrangler d1 insights massage-spa-db --timePeriod 1d --sort-by reads` should show no Front Desk query near the top.

**What happened (2026-12-09, about 03:00 Manila):** nobody could log in. `/branding` and the login lookup returned 500. The Worker log only said "Failed query"; the same query through a D1 binding gave the reason: *Your account has exceeded D1's free tier daily row read limit* (5 million rows a day on the free plan). Reads of small rows sometimes still went through, so `/health` looked fine.

**Why:** D1 counts every row a query scans, not the rows it returns. Several queries run on every Front Desk refresh (every 30 seconds per open screen) and on every logged-in request had no index, so each one scanned the whole table, and the tables grow every day. From `wrangler d1 insights` over three days:

| Query (where it runs) | Runs | Rows read each |
| --- | --- | --- |
| Reservations past their grace period → No-show (`lib/front-desk.ts`) | 4,165 | ~708 (all bookings) |
| Waiting Added Services (`lib/front-desk.ts`) | 4,131 | ~706 |
| Open clock-ins from earlier days (`lib/auto-clock-out.ts`) | 5,861 | ~300 (all of `dtr`) |
| Open Relief Shift (`auth/session.ts`) | 2,925 | ~316 |
| Open clock-ins (`modules/attendance.ts`) | 1,035 | ~306 |
| Late entries to check (`modules/attention.ts`) | 444 | ~708 |

About 5.2 million rows on the last day, and rising as bookings and time records grow.

**Fix (migration 0038):** indexes `bookings(status, scheduled_at)`, `bookings(entered_late, late_checked_at)`, `dtr(clock_out, business_day)` and `dtr(reviewed_at)`. `EXPLAIN QUERY PLAN` on a scratch copy shows each query above now searches an index instead of scanning. No code change.

**Worth considering:** Workers Paid ($5 a month) raises the limit to 25 billion rows a month, so a busy day can't lock the shop out again. The owner decides; it is changed in the Cloudflare dashboard.

**Daily sales: a Short column** (asked 2026-12-09, same branch). After Handed over, **Short** shows how much less was handed over than the cash from sales in the shop at that moment: the same check that turns Handed over red, summed over the day's handovers. It is red too, with the same explanation and reason when pointed at; blank when the full amount was handed over; — before go-live. What was kept back stays in Cash to hand over. It is in the Excel and CSV downloads with its definition. Checked on a scratch copy: a ₱500 handover against ₱1,000 shows Short ₱500.00 in red, Cash to hand over ₱500.00.

**Test fixed alongside:** `bookings.test.ts` "closes as a No-show 15 minutes after its time" failed when run between about 02:00 and 06:00 Manila (on `main` too): a reservation takes the Business Day of its time, and its four-hours-later one fell on tomorrow's, off today's board. The test now puts its three reservations on today's Business Day. 247 API tests pass at any hour.

## 33. Daily sales: Short is the previous day's Cash to hand over less the day's Handed over (`cr-17`)

**Status (2026-12-11):** `cr-17` is merged (`main` `3ff8902`) and deployed; see §34 for what came after. **Before (2026-12-09):** `cr-16` (§32) is merged and deployed. `cr-17` (items 1–10) changes how Short is computed, adds Cash Advance corrections, days not paid and Final pay, leaves the Owner's Set-aside and Vouchers sold out of the Royalty, lists a Royalty month's Gross Sales per day, pages the Guests list, makes every box easier to see, slims December pay, and adds Usernames and Change role. It carries migrations `0039_ca_write_off`, `0040_unpaid_days` and `0041_royalty_set_aside`, so the next is 0042. Not merged. 275 domain and 253 API tests pass; typecheck, lint and build are clean.

1. **Short, redefined** (asked 2026-12-09). The §32 Short compared each handover with the cash in the shop at that moment, which counted yesterday's leftover and stopped at the handover time, so it could not be checked against the rows and a carried shortfall showed again the next day. The owner's rule: **Short = the previous day's Cash to hand over − this day's Handed over.** Blank when nothing was handed over that day, or when at least the previous day's amount was handed over; — before go-live. For the first day of the range, the previous day's amount is the Sales Cash at the start of that day. Red, and pointing at it shows both amounts. Handed over keeps its own red check (less than the shop held at that moment, with the Receptionist's reason). The column definition and the report note say the new rule. Test: an opening count of ₱5,000 moved to yesterday and ₱3,000 handed over today shows Short ₱2,000.00; the single-day short handover now leaves Short blank. 249 API tests pass; typecheck is clean.
2. **A Cash Advance not from the shop's cash** (asked 2026-12-09). Money that was already missing at a Day Close was charged to the person as a Cash Advance, but every Cash Advance in the app was recorded as paid out of Sales Cash, so the same amount came out twice and Sales Cash went negative. `POST /cash-advances/:id/not-from-shop {reason}` (`day.reopen`, like the payroll release action in §29) removes the advance's Cash-out, keeps the advance and the balance, moves a closed day's expected cash and variance, and logs `cash_advance.not_from_shop`. Cash Advances history shows "paid out of the shop's cash" or "not from the shop's cash" on each advance, with a **Not from the shop's cash** action. The Give CA box already had the option; it now reads "Paid out of the shop's cash now", with a hint when it is unticked. Today's Sales and Guests are not affected: only Sales Cash, the Cash tab, Daily sales and the Day Close's expected cash.
3. **Write off a CA balance** (asked 2026-12-09). Migration `0039_ca_write_off` adds `note` to `ca_ledger` and a `write_off` entry, which lowers the balance like a repayment. `POST /cash-advances/write-off {staffId, amount, reason}` (Super Admin, `cash_advance.override`) takes up to the balance, works for staff who have left, and logs `cash_advance.write_off`. On Cash Advances, **Write off** opens a box with the amount (the whole balance by default) and the reason; the history shows "Written off · reason". Staff who have left stay listed while they owe, marked **Left**, without Give CA. My Pay shows the entry and the reason; its Total repaid leaves write-offs out.
4. **Don't pay this day** (asked 2026-12-09). A Receptionist who clocked in for an hour or so on a day that should not be paid. Migration `0040_unpaid_days` adds `unpaid_days` (staff, day, reason; unique per staff and day). On a Receptionist's **draft** payslip the Super Admin sees **Don't pay this day** / **Pay this day** on each day; it asks for a reason, recomputes the draft in place (keeping its CA Repayment), and is kept when the week is generated again. The day pays nothing (no holiday pay either), is not counted as present, and reads "Not paid · reason" on the payslip and My Pay; its time record stays. `PUT|DELETE /payrolls/:id/unpaid-days/:day` (`payroll.receptionist.manage`, draft only), logged as `payroll.day_unpaid` / `payroll.day_paid`. Receptionist only: a Therapist's pay is commission on services done.
5. **Final pay** (asked 2026-12-09). The Receptionist's pay usually waits for the Pay Week to end (`week_not_over`), so that no later work is missed. Someone who has left has no later work, so for a deactivated Receptionist who clocked in this week, before the week is over, the Super Admin sees a **Final pay** card on the Receptionist week: pick the last working day (starts at the last clock-in), confirm, and it makes that person's draft only, then opens it. The days after the last working day are saved as not paid ("After the last working day"), so they stay unpaid when the week is generated again; a day before it can still be left unpaid. `POST /payroll/weeks/:start/final-pay {staffId, lastDay}`: refused while still active (`still_active`), after the week is over (`week_over`, use Generate), for a day outside the week or after today, while a day up to the last one is open, or once the week's payroll is approved. Not offered for active staff, nor to the receptionist login, which cannot open the Receptionist payroll. Normal generation still waits for the week to end. Receptionist only for now; a Therapist's final pay would be a separate change.
6. **Royalty without the Owner's Set-aside** (asked 2026-12-09). Since §19 the Set-aside stayed in Royalty Gross Sales; the owner's rule now: it is the owner's, not the franchise's, so it is left out. Royalty Gross Sales = Services paid after Discounts − the Set-aside on each sale (capped at what the sale paid, so a FOC or a Voucher Redemption takes nothing off); Vouchers sold left out too, see item 7. Migration `0041_royalty_set_aside` adds `royalty_statements.set_aside`; the Royalty page shows it as its own column, and the month-so-far line and the dashboard forecast use the new rule. Drafts recompute on their own: November (draft, ₱1,050 of Set-aside) goes from ₱9,833.10 to ₱9,801.60. October and earlier are confirmed and fixed, and from before the Set-aside. Percentage Tax keeps counting everything received. GLOSSARY.md updated (Owner's Set-aside, Royalty Gross Sales).
7. **Royalty without Vouchers sold, and Gross Sales per day** (asked 2026-12-09). Vouchers sold are no longer in Royalty Gross Sales (`royaltyGross(services, setAsides)`); new statements store `voucher_sales` 0 and the page shows "—" for it. Statements already confirmed keep what they counted. Since a Voucher Redemption pays ₱0 for the Service, a vouchered Service never reaches the Royalty. November had no Vouchers sold, so it stays ₱9,801.60. The franchisor wants the month's gross sales day by day: on Expenses → Royalty each month opens to every Business Day of the month (up to today for this month) with Services paid, Owner's Set-aside and Gross Sales, a total equal to the statement (a note if the statement needs recomputing), the Royalty at its rate, and Excel / CSV downloads with the column definitions. `GET /royalty/:month/days` (`royalty.manage`); Daily Summaries supply days before Go-live. The table reuses the Reports page's `ReportTable` (now exported).
8. **Guests list paged, sorted and filtered** (asked 2026-12-09). The Guests page shows 25 guests a page with Previous / Next and "1–25 of N guests". Sort: Last visit (default), Name A–Z, Name Z–A, Most visits (ties by last visit, then name). Filter: All guests, SC or PWD, Senior Citizen only, PWD only; Regulars only and the search box still apply. Changing any of them goes back to page 1. `GET /guests?page=&sort=&type=&regulars=1` sorts and pages on the server; visit counts come from Bookings, so it reads every matching guest's visits and sorts in the Worker, fine for a few thousand guests. Without `page`, the list answers the search box as before (Guest picker, merging).
9. **Boxes easier to see, and a slimmer December pay** (asked 2026-12-09). Every text box and dropdown now has a darker border (`CONTROL_LOOK` in `components/ui.tsx`, shared by the Time and Date-time boxes). Before, a box given its own width lost its whole look, which is why the Guests search had no border; now a caller's width, height or padding replaces only that part. Search boxes (`SearchInput`: Guests, merging duplicates, Vouchers) show a magnifying glass on the right. Payroll → December pay drops the month columns and Deferred weeks from both tables: each name opens the months below the row (commission for the Year-end Bonus with the Deferred Deductions and their weeks; basic pay for the 13th Month Pay with any Adjustment). The printed pages still show the months.
10. **Change role, and Usernames** (asked 2026-12-09). Settings → Users: the Super Admin changes an active User's role from a dropdown (not their own); the User is logged out so the new role applies at their next login (`POST /users/:id/role`, audited `user.role_change`). Asked so a Therapist on the Reliever Login can be made a Receptionist while there is none, and switched back later. Usernames (migration `0042_usernames`, unique, lower-cased): existing accounts get first-last (spaces to dashes, apostrophes, dots and commas dropped, `-2` for a repeat name); Create New User asks for one, suggested from the name; the Super Admin can change one (`POST /users/:id/username`, audited). Log in asks for the Username; an email (anything with @) still works, so nobody is locked out. Letters, numbers, dots, dashes or underscores, 3 to 40.

## 34. Correct payment method, and one Correct… menu per row (`cr-18`)

**Status (2026-12-11), superseded by §35's status:** `cr-17` (§33) is merged (`main` `3ff8902`); `cr-18` starts from it. Merged (`main` `afa1a1c`) and deployed. No migration (next is still 0043). 275 domain and 257 API tests pass; typecheck and lint are clean.

1. **Correct payment method** (asked 2026-12-11). The Receptionist entered a ₱750 sale as Cash when a companion had paid for two guests with one GCash transfer, so the Day Close read ₱750 short. Agreed with the owner: **no "Companion" Payment Method.** A Payment Method says how the money came in (Cash or GCash), not who paid; a third method would have no drawer to be counted in. A companion paying for several guests is GCash on each Sale with the same reference (references were never unique). GLOSSARY.md (Payment Method) says so. The fix for a wrong method is a correction:
   - `POST /sales/correct-payment {kind: 'sale' | 'voucher_sale', paymentId, method, gcashRef?, reason}` (`day.reopen`, Super Admin). Switches one payment line between Cash and GCash; the amount stays. GCash needs a reference; Cash clears it. Refused for a voided sale (404) or no change (400).
   - On a closed day, expected Cash and GCash move by the line's amount and the variance follows; what was counted stays, and later days don't move (each starts from the previous day's counted cash, ADR 0003). On an open day the Day Close counts it as it stands. Cash Handovers stay as recorded.
   - Price, Commission and Royalty don't change, so an approved or released Payroll doesn't block it (unlike Correct service).
   - Voucher sales too, so the same mistake there can be fixed. Audited as `payment.correct_method` / `voucher_payment.correct_method` with before and after.
   - `GET /sales/day-detail` now gives each payment line's id and GCash reference, and the day's paid Voucher sales (buyer, Service, quantities, total, card serials, payment lines).
2. **Correct sales page: one Correct… menu per row** (asked 2026-12-11). Four buttons per row, with forms squeezed into the last column, had no room for a fifth. Each row now has one **Correct…** dropdown (Start time, Service, Room, Added time, Payment method). A correction that can't be made is greyed with the reason, e.g. "Added time (none added)". Picking one opens it right away in a full-width box under the row, with Why, Save and Cancel; there is no separate Proceed button. **Paid** shows the method ("₱750.00 Cash", or "₱400.00 Cash + ₱350.00 GCash"). A new **Vouchers sold** card lists the day's Voucher sales with the same menu (Payment method only). The payment box has a Cash/GCash choice per line, a GCash reference box when GCash is picked, and a line showing what a closed day becomes ("Expected cash ₱1,250.00 → ₱500.00 · GCash ₱0.00 → ₱750.00 · counted stays ₱500.00 · variance becomes none"). The Day Close card now shows expected GCash too.
3. Tests: a closed day's ₱750 cash sale corrected to GCash (Receptionist refused, blank reference refused, no-change refused) puts the variance at none and keeps Commission, and back to cash moves it back; a Voucher sale corrected to GCash is counted as GCash by the open day's close preview. Checked in a browser on a scratch copy of the local database: the case above end to end, a Voucher sale, and Correct room from the new menu.

**Pick up here:** the owner approves and pushes. After deploy, on production: Correct sales → the day of the ₱750 sale → Correct… → Payment method → GCash with the companion's reference. The variance becomes none. If the other guest's sale was already GCash with that reference, nothing else to do.

## 35. Remove service, and the desk cancels an Added Service before payment (`cr-19`)

**Status (2026-12-11), superseded by §36's status:** `cr-18` (§34) is merged (`main` `afa1a1c`); `cr-19` starts from it. Merged (`main` `4cc5ced`) and deployed 2026-12-11; health `0043_added_service_cancels`. Migration `0043_added_service_cancels` (next is 0044). 275 domain and 259 API tests pass; typecheck, lint and build are clean.

Asked 2026-12-11: the Receptionist added a Service, with added hours, to a Guest by mistake. It was paid in cash on a day now closed (the Guest really paid only for the first Service, so the day read short), and that Therapist's earlier payroll is approved, though this sale falls in the week of Dec 7–13, not generated yet. Nothing could take it out: an Added Service starts by itself when the first is marked Done, checkout refuses to leave any Service of the stay out, and voiding needs an open day and then charges it again. Agreed with the owner (grilling Q1–Q14):

1. **Correct sales → Correct… → Remove service** (Super Admin, `day.reopen`). `POST /sales/remove-service {bookingId, reason}`. Added Services only (`not_added_service` for a Guest's first Service), paid ones only (`not_paid`), open or closed day. The Sale is voided (never deleted) and the Booking cancelled, with any Top-ups on it, so it counts in no sales, Gross Sales, Royalty or Commission. Its payment lines leave the day: on a closed day expected Cash and GCash drop by them and the variance follows; what was counted stays. A Voucher used on it goes back to unused. Refused once that Therapist's Payroll for the week is approved (`payroll_locked`). Audited as `sale.remove_service` with the sale and its payments. `GET /sales/day-detail` sends `addedService`; the row shows an **Added service** badge, and the box shows what a closed day becomes ("Expected cash ₱1,500.00 → ₱500.00 · … · variance becomes none").
2. **The desk cancels an Added Service before payment.** `POST /bookings/:id/cancel` now also takes an Added Service that is under way or done, as long as it is not paid (`already_paid` points to Remove service), the last one first (`service_after`). Stopped under way, it ends now. Its times are kept, and the Rotation counts a cancelled Booking that started, so the Rotation place it cost is not given back (owner, Q8). The Guest pays nothing for it, the Therapist earns nothing; the stay checks out without it. Buttons: **Cancel added service** on the room card (when nothing follows it) and on its line at checkout. Past `ADDED_SERVICE_FREE_CANCEL_MIN` (15) minutes the box warns: "only cancel if this was entered by mistake. A guest who stops now pays the whole service" (owner, Q7 and Q13: the owner enforces it, not the system).
3. **Needs Attention:** "N added services cancelled by the desk", urgent (red) if any ran past 15 minutes, until the Super Admin ticks **Checked** on the Dashboard list (`GET /bookings/cancelled-added`, `POST /bookings/cancelled-added/checked`). Migration 0043 adds `bookings.cancel_checked_at` with an index on (status, cancel_checked_at) and marks every earlier cancellation checked; other cancels and the Super Admin's own removals are marked checked when made.
4. Tests: a closed day short ₱1,000 from a paid 2-hour Added Service (desk refused, first Service refused) reads no variance after Remove service, the sale is voided and only the real one is listed; the desk cancels the last Added Service first, cancels one 30 minutes in (red on Needs Attention), the therapist is free but stays behind the other one, the stay checks out without it, and Checked clears it. Checked in a browser on a scratch copy of the local database: both flows end to end.

**Pick up here:** the owner opens the PR from `cr-19` to `main` and merges; migration 0043 runs on deploy (health should then report `0043_added_service_cancels`). Then on production: Correct sales → Dec 11 → the wrong Added Service → Correct… → Remove service, with a reason. The day's variance should read none (Q9: the Guest paid only for the real Service). Tell the Receptionist about **Cancel added service** and the 15-minute rule.

## 36. Add a service after this, and Day Close notes on view (`cr-20`)

**Status (2026-12-12), superseded by §37's status:** `cr-19` (§35) is merged (`main` `4cc5ced`) and deployed (health `0043_added_service_cancels`); `cr-20` starts from it. Merged (`main` `71db704`) and deployed 2026-12-12. No migration (next is still 0044). 275 domain and 260 API tests pass; typecheck, lint and build are clean.

Asked 2026-12-12: on Dec 11 a Guest had C1 and asked for 30 more minutes. A Combo can't be topped up, so the desk rightly added a 30-minute Back Massage as an Added Service, then put 3 Top-ups on it (2 hours, ₱950) and changed the C1 itself to a Back Massage with a Top-up (₱500); she was charged ₱1,450 and paid ₱950. The owner then used Remove service on the 2-hour one, Remove added time and Correct service back to C1 on the first. That left her 30 minutes unrecorded, and no correction could add a Service to a past day. Agreed with the owner (Q1–Q5):

1. **Correct sales → Correct… → Add a service after this** (Super Admin, `day.reopen`). `POST /sales/add-service {afterBookingId, serviceId, therapistId?, startedAt?, statutory?, complimentaryReason?, method, gcashRef?, reason, preview?}`. Only after the last finished Service of a paid stay (`not_paid`, `not_last`); open or closed day. A follow-on Added Service in the same Room, by default the same Therapist, starting when that Service ended (editable, same Business Day, not in the future). Priced and commissioned by the checkout rules at its start (a running Promo applies by itself; Senior/PWD with an ID, or Complimentary), paid in Cash or GCash. On a closed day expected Cash or GCash rises by it and the variance follows; what was counted stays. Refused if the Therapist or Room had another Guest then (`busy`) or that Therapist's Payroll for the week is approved (`payroll_locked`). With `preview` nothing is written; the form shows the time, price, Commission and what the day becomes. Audited as `sale.add_service`. No Rotation place or Visit changes. `GET /sales/day-detail` sends `therapistId` and `last` per Service.
2. **Day Close notes are shown** (asked 2026-12-12: the note was saved at close but shown nowhere). On the Day Close card of Correct sales, and as a **Close note** column in the Daily sales report (and its Excel/CSV).
3. Tests: a closed day ₱250 over from an unrecorded 30-minute Back Massage after a C1: the desk is refused, a start that runs into another Guest in the Room is refused, a preview writes nothing, a blank reason is refused; adding it records the follow-on at the C1's end with its Commission and puts the variance at none; a second one after the C1 is refused (`not_last`); the close note shows on Correct sales and Daily sales. Checked in a browser on a scratch copy: the form, its preview line, saving on a closed day, and the note in both places.

**The ₱1,950 left on Dec 11** (worked out 2026-12-12 from production, read-only): at close it was ₱1,900 expected (₱2,500 in the shop at the start + ₱3,850 cash sales − ₱4,450 payroll paid from the drawer) against ₱3,350 counted, ₱1,450 over, with the note "cash advance of the therapists". Her stay was −₱500 of that; once her Back Massage is added it is 0, and ₱1,950 stays. That is exactly three of the four payroll payments recorded from the drawer that night (₱950 + ₱500 + ₱500, each the second payment on its Payroll for the week of Nov 30); the fourth (₱2,500) equals the cash at the start, and the count equals the day's real cash sales. Names are in the local `docs/HANDOFF.md` only. If those three were paid from other money: Not from the shop's cash on each of the three releases (variance 0). If they were paid from the drawer after the count: Correct count to ₱1,400 (variance 0, and Dec 12 starts right).

**Pick up here:** the owner approves and pushes. After deploy, on production: Correct sales → Dec 11 → her C1 → Correct… → Add a service after this → BM30, start 7:46 PM, Cash, with a reason (₱250). Then settle the ₱1,950 as above, once the Receptionist says how the three payments were really paid.

## 37. The Government Deduction Refund with the Year-end Bonus, and lists by surname (`cr-21`)

**Status (2026-12-14), superseded by §38's status:** `cr-21` is merged (`main` `cb0c89d`) and deployed (health `0044_refund_with_bonus`), and the refunds are loaded on production. **Before (2026-12-12):** `cr-20` (§36) is merged (`main` `71db704`) and deployed; `cr-21` starts from it. Pushed, not merged. Migration `0044_refund_with_bonus` (next 0045). 275 domain and 260 API tests pass; typecheck, lint and build are clean. Safe to merge during opening hours: nothing at the front desk, checkout, sales or Day Close changes, and 0044 only adds `bonuses.refund` and rebuilds the empty `deduction_refunds`; Deploy all (DB, then API, then UI) avoids the Payroll pages showing errors for the minute the three deploys overlap.

Asked 2026-12-12: the owner was unsure how to split each Therapist's refund by agency and wants both the Deferred Deductions and the refund on the Year-end Bonus, nothing on the weekly pay, with the bonuses released on Wed Dec 16. The Year-end Bonuses were computed on Dec 12, before any refund was entered. The Receptionist's refund and 13th Month Pay are settled: nothing of hers changes.

1. **A Therapist's refund is paid with the Year-end Bonus** (ADR 0010, amended). `POST /deduction-refunds` for a Therapist takes no Pay Week: it is stored with `bonus_year` (this year), `week_start` null, nothing applied to Deferred Deductions and no Payroll line. If that year's bonus is computed and unpaid, its new `bonuses.refund` is set at once; computing the bonus picks refunds up. Refused once the bonus is paid (`bonus_paid`), and removing one then is refused too. The bonus takes off all Deferred Deductions as before; takes home = bonus − Deferred Deductions + refund. Marking a bonus paid is refused if its refund no longer matches (`stale`). The Receptionist keeps the Payroll path.
2. **Checklist:** step 5 says the refund goes with the bonus; step 6 is now "Compute the Year-end Bonus with the refunds" (done when every refund's bonus carries it), step 7 "Pay the Year-end Bonuses carrying the refund" (done when they are paid).
3. **Screens:** the refund table shows Owes now, the refund by agency and "Paid with: Year-end Bonus" (Not computed yet / Computed / Added to the bonus / Paid). December pay's Year-end Bonus table has a Refund column; a name opens the refund by agency; the printout has a Government Deduction Refund line by agency.
4. **Names as Surname, First name**, sorted by surname: the Deferred Deductions table, the refund table, the Year-end Bonus table and its printout. 13th Month Pay is left as it was.
5. **Migration 0044** rebuilds `deduction_refunds` (nothing references it; empty on production) to make `week_start` nullable and add `bonus_year` and `note`, and adds `bonuses.refund` (default 0).
7. **Reasons on the bonus printout** (asked 2026-12-12, so staff can read it through themselves): under Deferred Deductions, why they are owed and the weeks with their dates (e.g. "Week 14 (Mar 30 – Apr 5)"), and that the shop paid them to the agencies; under the refund, why there is one (a flat weekly amount before the system, five-week months took more), the agencies ("PhilHealth ₱200.00 + Pag-IBIG ₱160.00, less SSS ₱32.00 where too little was taken"), and the refund's own `note` when it differs from the usual.
8. **No typing the refunds:** the owner asked for them to be added in one go. They are loaded straight into production after deploy by a script kept outside the repo (it names staff and pay), which writes the refunds, sets each unpaid Year-end Bonus's refund, and audits each as `deduction_refund.set`. It also takes the five unremitted March weeks off one Therapist's opening Deferred Deductions (audited as `deferred_deductions.opening`, the checklist's step 2) and lowers her unpaid bonus's deduction to match.
6. Tests: a refund entered before and after the bonus is computed, the bonus's deduction, refund, by-agency split and takes home, no Payroll change, Surname order, Remove and re-enter, paying clears what is owed, a stale refund refused, a refund on a paid bonus refused, and the reminder ticking from the bonus. Checked in a browser on a scratch copy.

**The refunds** (worked out 2026-12-12 from production payrolls, read-only): each enrolled Therapist was charged ₱204.50 a week (SSS ₱92, PhilHealth ₱62.50, Pag-IBIG ₱50) until go-live and ₱170 a week (₱80, ₱50, ₱40) for the November system weeks; the true monthly share is ₱850 (₱400, ₱250, ₱200). January–October: SSS −₱44, PhilHealth +₱187.50, Pag-IBIG +₱150; November (one flat week and four system weeks): +₱12, +₱12.50, +₱10. So **₱328.00: SSS −₱32.00, PhilHealth +₱200.00, Pag-IBIG +₱160.00**, the same for each, except one Therapist whose March was not remitted (₱155.50: −₱92.00, +₱137.50, +₱110.00, if March stays unremitted and those weeks come off what they owe). The Not Enrolled Therapist has none. Names and the open question are in the local `docs/HANDOFF.md`.

**Not built:** recording a collection of leftover Deferred Deductions on a Receptionist Payroll (the deduction ledger only takes collections from Therapist Payrolls and the Year-end Bonus). Not needed for the production pair, whose bonus clears what is owed.

**Pick up here:** the owner approves and pushes; Deploy all applies 0044. Then load the refunds on production (local scratch script, see `docs/HANDOFF.md`); the owner sets the refund payout date to Dec 16, checks the Year-end Bonus table (no recompute needed: recomputing after Dec 13 would stretch the period), prints and pays on Dec 16.

## 38. One Staff record per person, with an Employment History (`cr-22`)

**Status (2026-12-14), superseded by §39's status:** `cr-22` is merged (`main` `d580fe3`) and deployed. **Before:** pushed, not merged. Starts from `main` `cb0c89d` (§37). Migration `0045_employment_terms` (next 0046). The grouped menu and Help page, planned but not started, takes the next CR and touches none of these files.

Asked 2026-12-14: a role change made the owner deactivate a record and add a second one for the same person; the owner wants one record per person (ADR 0011). Owner's choices: history on its own table with a copy of the current role on `staff`; join existing pairs with a Merge action; Deferred Deductions kept after a change and collected only when the owner chooses; 13th Month Pay for the days after a change in December carried into January (recompute the year in January: paid lines stay); My Pay shows every role's Payslips; no future-dated changes.

1. **Employment History** (`employment_terms`): role, from, to (null while current) and that role's pay terms. Migration 0045 adds one open row per record from its current columns, from the hire date. `@spa/domain` `employment.ts`: `termOn` (the first row also covers earlier dates), `daysAs`, `termIn`, `payWeekEndsFor`, `roleChangeProblem`, `mergedTerms`.
2. **Change role** (`POST /settings/staff/:id/role`): new role, from (today or earlier), its pay terms, a note. Refused in the future, on a day an approved Payroll of the old role covers, or before a Therapist's last service. Undo (`DELETE …/role`) while no approved Payroll used it. Editing pay terms on the record edits the current row too. Someone who was a Therapist keeps their Qualification on record.
3. **Read by date:** Payroll generation picks whoever held the role on a day of the week and pays only those days (the rest show "Another role on this day" and can't be made paid); a role change is not leaving for Deferred Deductions; the month of a change splits Government Deductions over the person's own Pay Weeks; the refund's kind is the role on 2026-11-30; DTR entries lock with the Pay Week of their day's role, and the desk can't correct an entry unless both today's role and that day's are ones it corrects; the Deferred Deductions list keeps anyone who was a Therapist; Sales per therapist counts only Therapist days; a Payslip shows the class held that week, and a later role's Payslips show Deferred Deductions still owed.
4. **Merge** (`GET`/`POST /settings/staff/:id/merge`, Super Admin): the older record keeps its id; every row of the other moves onto it (`STAFF_REFS`, checked by a test against the database's foreign keys), the audit log is re-pointed, the other is deleted and a `staff.merge` audit row keeps it, all in one D1 batch with `defer_foreign_keys`. The preview lists what moves and the history after; it refuses clashes and work on the wrong side of the date.
5. **Screens:** Settings → Staff → Role & history (the history, Change role with where the Pay Weeks fall, Undo) and Merge… on an inactive record; My Pay labels each Payslip's role when there is more than one.
6. Tests: domain (the shared Sunday, a mid-week change, the month split, merging terms) and API (both Pay Weeks around a change, the guards and undo, DTR rights, merge without changing a figure, clashes, every Staff id column listed).

**Not built:** recording a collection of leftover Deferred Deductions on a Receptionist Payroll (the deduction ledger only takes collections from Therapist Payrolls and the Year-end Bonus). Not needed for the production pair, whose bonus clears what is owed.

**Pick up here:** the owner approves and pushes; Deploy all applies 0045. After the last Therapist Payroll before the change is released and the Year-end Bonuses are paid, merge the production pair from Settings → Staff (details in the local `docs/HANDOFF.md`). In January, recompute 2026 13th Month Pay to add the December days after the change.

## 39. Grouped menu, Help page, the owner's Cash, Correct sales and Daily sales changes, and the Receptionist's Cash Advance (`cr-23`)

**Status (2026-12-14), superseded by §40's status:** `cr-23` is merged (`main` `1695ceb`) and deployed. **Before:** `cr-22` (§38) is merged (`main` `d580fe3`); `cr-23` starts from it. Pushed, not merged. No migration (next is still 0046). 286 domain and 267 API tests pass (after item 9); typecheck, lint and build are clean.

Asked 2026-12-14. The owner wants a menu that is easy to scan and a Help page the new Receptionist can look things up in, after three real mix-ups at Day Close: payroll paid from the drawer after the count was typed, a payroll payment typed ₱100 too high (the ₱100 paid the next day), and the handover amount typed as the drawer count.

1. **Menu in groups** (`@spa/domain` `menuFor(role)`, drawn by `Layout`): Today (Dashboard, Front Desk, Guests, Vouchers, Cash), Staff (Time Records, Payroll, My Pay), Shop (Inventory, Expenses, Price List), Reports (Reports, Finance), Owner tools (Correct sales, Paper backup, Settings), then Help for every role. Same permission rules as before; a group a role can't see is left out, so the Receptionist and the Reliever start with Front Desk. The folded menu below 1280px draws the same groups.
2. **Help** (`/help`, everyone): guides grouped by situation (Daily routine, Closing the day, Fixing mistakes, Time records, Relief days, Pay and cash advances), each a title, numbered steps and notes. Each guide names the roles it is for; where only the Super Admin can fix something, the desk's version says to tell the owner. A search box matches every word typed (any order, case ignored, the start of a word counts) in a guide's topic, title, steps and notes; while searching, matches open. `@spa/domain` `findGuides`; content in `UI/src/pages/help/guides.ts`, taken from GLOSSARY.md, the ADRs and this plan. Day Close says: record every payment and the handover first, then count only what is left in the drawer; a payroll payment typed wrong is not edited: each day's count stays true and both days get a note.
3. **Cash tab:** a payroll payment in the history reads "Payroll paid to <name> · week of <date>" (`GET /cash/transfers` adds `paidToName`, `payWeekStart`). The lines under Sales cash in the shop are reworded: Cash sales on <day>, Cash kept after the last handover (or Cash counted at the start), Paid out from sales cash, Extra cash found at Day Close / Cash missing at Day Close, each with a one-line explanation.
4. **Correct sales:** every correction made to a day is listed under the close note, oldest first: when, by whom, what changed (the count before and after, the method, the price) and the reason. Read from the audit log (`GET /sales/day-detail` adds `corrections`), using subqueries, not id lists, because D1 takes at most 100 bound values. Services finished and Vouchers sold are tabs. A voucher sale lists every card serial sold, comma separated, not a first-to-last range (cards handed over are not always consecutive).
5. **Daily sales:** the Short column is gone (§33's rule is no longer shown), and Cash to hand over comes before Handed over: … Paid out of cash, Cash to hand over, Handed over, Close note. Handed over keeps its red check.
6. Tests: the menu for each role; Help search and role filter; a closed day's two payment-method corrections and a count correction listed with label, detail and reason, and not on another day; a payroll payment's payee and Pay Week on the Cash history; Daily sales columns without Short. Checked in a browser on a scratch copy: the grouped menu (folded and full width), Help and its search as Super Admin and Receptionist, and the Correct sales tabs. The Reliever's menu is checked by the domain test only (its login needs an open Relief Shift).

7. **The Receptionist's Cash Advance follows the Therapist rule** (owner's decision 2026-12-14, ADR 0012): only out of last week's (Sunday to Saturday) Payroll once it is generated and while it is still a draft, up to its net pay before advances, and that Payroll takes it back in full. Refused before it is generated (`no_payroll`), once it is approved (`no_payroll`), and while an approved Receptionist Payroll is not fully released (`payroll_unreleased`). Still Super Admin only (`payroll.receptionist.manage`). `receptionistCap` in `payroll.ts`; `GET /cash-advances/balances` sends `cap` and `unreleased` for the Receptionist too; the payslip lists the week's advances. A balance from before this rule (opening or older advances) is still repaid by the standing CA Repayment, and `PUT /payrolls/:id/ca-repayment` can't go below the week's own advances (`below_advances`); the Cash Advances tab shows "Repays ₱X a week" only while such a balance remains. GLOSSARY (Cash Advance, CA Repayment) and the Help guide follow. Test: refused before the payroll exists, capped at its net, taken back in full and kept when generated again, refused while approved and unreleased and after release, balance back to zero. The merge test in `employment.test.ts` now sorts payrolls fully (it failed now and then on ties).

8. **Staff list filter** (Settings → Staff): Active (the default), Inactive or All, each with its count. UI only; Merge… shows on inactive records, so an old record to merge is under Inactive.

9. **Daily sales: Total sales** after Vouchers sold, before GCash in: Services paid plus Vouchers sold, on imported days too. Tests in `sales.test.ts`, `reports.test.ts` and `backfill.test.ts`. It is bold on the screen and in the Excel download: a report column can now say `bold`.

The staff printouts moved to §40 (`cr-24`).

## 40. Staff printouts: Staff profile, certificate on file, Certificate of Employment (`cr-24`)

**Status (2026-12-14), superseded by §41's status:** `cr-24` is merged (`main` `f74e529`) and deployed. **Before:** `cr-23` (§39) is merged (`main` `1695ceb`); `cr-24` starts from it. Pushed, not merged. Migration `0046_staff_printouts` (next 0047). 293 domain and 270 API tests pass; typecheck, lint and build are clean.

The owner approved the samples (Staff profile, certificate, COE) and asked for a header like the payroll printouts with the owner as signatory. Settings → Staff → a staff member → **Print…** opens `/staff/:id/print?doc=profile|certificate|coe` (Super Admin, `settings.manage`), with a Print button; the app's menu is left off the paper.

1. **Letterhead** on all three: logo, business name, address and contact number from Settings → Business.
2. **Staff profile** (like a resume): name, current role, in service since (with years and months), personal details, date hired and resigned, Employment History oldest role last (back-to-back rows of one role joined), certificates with Valid / Expired / Renewed (a later one of its kind) and "scan on file", government numbers. No pay amounts.
3. **Certificate on file**: its number and dates; the scan prints full width when the link is an image (JPG, PNG, WebP, GIF), otherwise the page offers Open the scanned certificate.
4. **COE**: "This is to certify that Ms./Mr. … has been employed by … from <hire date> to the present" (or "was employed … to <resign date>"), each role with its dates, the purpose typed when printing (empty → "whatever legal purpose it may serve"), pay only if Include pay is ticked (daily rate, commission, or the Minimum Wage Rate). Signed by the Signatory set in Settings → Business, so no name is written into the code. Refused until the hire date, and for someone who has left the resign date, are on file.
5. **New fields** (0046; §41 replaces how the resign date is entered): `staff.resigned_on` (Edit, shown when Currently working here is unticked, cleared when ticked again; refused while active or before the hire date; a merge takes the newer record's); `certificates.scan_url` (https only; add with the certificate or Add/Change scan link later; Certificates opens for anyone with certificates on file, adding new ones still Therapists only); `branding.signatory_name` and `signatory_title`.

Wording rules live in `packages/domain/src/staff-print.ts` with tests. API tests: scan link https only and cleared by an empty link, resign date rules, signatory saved and left alone when not sent. Checked in a browser on a local copy with a made-up person: profile, COE with pay and purpose, certificate page with a non-image link, the Print… panel.

6. **Inventory search** (Stock tab): a search box over item names (every word must appear). Typing the first letter sets the kind to All kinds, the stock filter to All items and unticks Only low, so e.g. every towel shows; the filters can be narrowed again while searching. UI only.

7. **A Therapist's Relief Shifts on the Payslip.** Relief pay was worked out per day (Receptionist rules at the Minimum Wage Rate) but only the day's total was kept, so the Payslip showed one Relief pay line. Each Therapist day now keeps the Relief Shift's own figures (`TherapistDay.relief`, in `breakdown_json`), and the Payslip shows a Relief pay column, "Relief Shift (front desk)" on those days, and a Relief Shifts table: late / undertime, Overtime minutes and pay, and each day's pay. Drafts pick it up when generated again; approved Payrolls keep what they had. No migration. Tests in `payroll.test.ts` (domain) and `relief.test.ts`.

8. **Front Desk: Today's Cash In** beside Today's Sales: the Cash part of today's payments for services and vouchers, with the GCash part under it ("not in the drawer"); Today's Sales now says it is Cash and GCash, vouchers included. The desk mixed up Sales with the cash it holds. `GET /front-desk` sends `today.cash`. Not the same as Sales cash in the shop, which also counts cash kept from before and takes off what was paid out. Test in `reports.test.ts`.

9. **Expenses → Spending: what each tile counts.** "Spent" becomes "Total spent in <month>" (highlighted): Expenses + Cash-outs + Inventory purchases, each counted once, Payroll not included. Each tile gets a one-line description. UI only.

**After deploy:** the owner sets Signatory and title in Settings → Business, and adds resign dates and scan links where wanted.

## 41. Leaving, staff contacts, Phonebook and print sizes (`cr-25`)

**Status (2026-12-15):** merged (`main` `99303ec`) and deployed. Migration `0047_staff_leaving_phonebook`. 293 domain and 277 API tests pass; typecheck, lint and build are clean.

Agreed with the owner on 2026-12-15:

1. **Leaving.** Actions… → Deactivate… asks for Resigned, Terminated or Other, the last day worked (required, today or earlier) and private comments (`POST /settings/staff/:id/leave`); it disables their login and ends its sessions. The same call corrects the details later; `POST …/reactivate` clears them (the audit log keeps them) and leaves the login disabled. The Currently working here box is gone, and PATCH no longer takes `active` or `resignedOn`. Moving to another position stays a Role change (ADR 0011), and the form links to it. A record whose login is disabled can still be saved.
2. **Printouts.** The Staff profile says Terminated or Resigned with the date, never the comments; with no last day recorded it claims no end date (it used to show the print date). The COE gives only dates and roles. SSS, PhilHealth, Pag-IBIG and TIN each have their own label, two to a line. Contact number and emergency contact are on the profile.
3. **Print size.** The pages scale down on laptop screens but went back to 16px on paper, with no paper margins set. The staff printouts now set A4, their margins and a 10.5pt base; the COE leaves no room for the browser's own header and footer.
4. **Staff contacts.** Contact number, and an Emergency Contact's name, relationship and number, all optional, with a Contact details missing badge on active staff. Outside Relievers have them too.
5. **Staff rows.** One Actions… dropdown instead of up to six buttons. Certificates shows the list first; Add certificate opens the form.
6. **Turned away** is an amber button, "+ Turned away", with today's count under it.
7. **Phonebook** (`/phonebook`, capability `phonebook.use` for every role): Guests (the same Guest Records, now with an address), Vendors & services (the same Vendors, with `sells_items` deciding who is offered for purchases), Government (new `agencies`) and Staff (read only: name, address, numbers and emergency contact of active staff). Everyone adds and edits; only the Super Admin deletes, and only what nothing points to (otherwise merge the Guest, hide the Vendor).
8. **Agencies** are loaded by the migration from public listings, each Not checked yet until someone calls and presses It works; changing the numbers clears the check. Emergency lines are listed first, and 911 is never marked for checking.
9. **Help** has new Phonebook and Staff records topics, and guides for Turned away and the Today boxes.

Checked in a browser on a local copy as owner and Receptionist; the Staff profile and COE were printed to PDF in Chrome, before and after, but not on the shop's printer.

**After merge and deploy:**

1. Run Deploy all (it has a migration) and check that health reports `0047_staff_leaving_phonebook`.
2. Leaving details from before this version are entered on production, not in a migration: the repository is public, so it holds no staff names or reasons.
3. The owner fills in contact and emergency numbers for anyone marked Contact details missing.
4. The desk calls the agencies marked Not checked yet, emergency lines first (never 911), and corrects or ticks each.
5. The owner prints one COE on the shop's printer, with Scale on Default.

## 42. The Receptionist's leave (`cr-26`)

**Status (2026-12-17), superseded by §43's status:** `cr-26` is merged (`main` `b9513f6`) and deployed 2026-12-16, health `0049_sick_leave`. **Before (2026-12-15):** `cr-25` (§41) is merged (`main` `99303ec`) and deployed; `cr-26` starts from it. Migrations `0048_leave` and `0049_sick_leave` (next 0050). 303 domain and 295 API tests pass; typecheck, lint and build are clean.

Asked by the owner on 2026-12-15, with the rules in [ADR 0013](adr/0013-paid-leave-days-on-the-next-open-payroll.md):

1. **Filing.** My Leave (`/my-leave`, `leave.file`, the Receptionist and not the Reliever): one day per Leave Request, with a reason. After one year of service, 5 days each calendar year of Service Incentive Leave (from 2026-12-14, all 5 for 2026) and 5 of Sick Leave (from 2027). Planned leave is filed at least a day ahead, up to the end of next year; a sick day until 2 days after coming back to work. Unpaid Leave only when no Service Incentive Leave is left or it has not started. With no Sick Leave left, a sick day uses Service Incentive Leave (`for_illness`). Refused: a Rest Day, a day with a time record, and paid leave on a Regular Holiday, which is paid already.
2. **Approval.** A Needs Attention item, urgent when the day is tomorrow or sooner, and an email where email is configured (it is off in `API/wrangler.toml`). Leave (`/leave`, `leave.approve`, Super Admin): approve, decline with a reason, or cancel an approved day until its Payroll is approved.
3. **Payroll.** Approved Paid Leave is its own line (`paidLeave`) at the daily rate. A day carried to a later Payroll is the first row of its breakdown. Approving leave updates a draft Payroll that is already generated, and a Payroll made before a change to leave can't be approved until it is recomputed.
4. **Leaving and Role change** cancel leave after the last day as Receptionist and show what is owed. They can't be changed or undone while Unused Leave is on a Payroll not yet approved: take it off first.
5. **Unused Leave** shows on Leave and in Needs Attention when it is due, with Add to payroll. It is paid at the daily rate of the day it is added; Sick Leave never is. The first year end is January 2027, for 2026.

The domain rules are in `packages/domain/src/leave.ts`. Checked in a browser on a local copy as owner and Receptionist, on a laptop and a phone size; the Unused Leave card was seen with sample figures only, since none can be due before January 2027.

**After merge and deploy:**

1. Run Deploy all (it has a migration) and check that health reports `0049_sick_leave`.
2. Check that the Receptionist's login is linked to their Staff record (Settings → Staff) and that the record has the right hire date; without both they can't file paid leave.
3. In January 2027, add the unused leave of 2026 to the payroll under Leave.

## 43. Deferred Deductions by bonus year, a Bonuses report, 13th Month Pay on My Pay, and Staff contacts in the Phonebook (`cr-27`)

**Status (2026-12-18), superseded by §44's status:** `cr-27` is merged (`main` `4985e11`) and deployed 2026-12-18. **Before (2026-12-17):** `cr-26` (§42) is merged (`main` `b9513f6`) and deployed; `cr-27` starts from it. Pushed, not merged. No migration (next is still 0050). 304 domain and 303 API tests pass; typecheck and lint are clean. Checked in a browser on a scratch copy of the local database, as owner and Receptionist, after computing and paying 2026 bonuses there. The test for the login check (a Staff member can be saved and deactivated with a disabled login linked), left uncommitted on `cr-21` and never merged, is carried over into `API/test/payroll.test.ts`; the fix itself is already on `main`.

Agreed with the owner on 2026-12-17 after a grill. The 2026 Year-end Bonuses, with the Deferred Deductions and the Government Deduction Refunds, were paid on Dec 16.

1. **Deferred Deductions stays** under Payroll. It is not a 2026 thing: the Take-home Floor and weeks away with no work keep adding owed weeks, and weeks after the 2026 cut-off (Dec 6) are already owed toward the 2027 Year-end Bonus.
2. **Grouped by Bonus year** (glossary). The tab opens on the open bonus year ("Owed toward the 2027 Year-end Bonus") and lists the weeks owed by number and dates (e.g. "Week 50 (Dec 7 – 13)") in place of the opening-balance columns. A toggle shows past and paid bonus years, read-only: per person what was owed, taken from pay, taken by the bonus, and the refund. With nobody owing, the tab stays and says "No therapist owes Deferred Deductions".
3. **2026 only, moved into the 2026 view, read-only:** the Government Deduction Refund card (with its checklist and payout date, and its Needs Attention reminder stops) and the "From your records" and "Opening balance" columns. Nothing is deleted.
4. **Reports → Bonuses** (Super Admin, beside Payroll; both in Finance since §47): a year picker in place of From/To (only years with a paid bonus) and the Payroll report's Staff filter. Two sections: Year-end Bonus (Therapists, by bonus year: Commission, Bonus %, Bonus, Deferred Deductions, Refund, Takes home, Paid on) and 13th Month Pay (the Receptionist, by calendar year). Paid ones only. Each row's Print reprints the same printout as December pay, no new layout. Therapists have no logins, so this is where their history is read and printed; no Therapist logins for now.
5. **My Pay: a "13th Month Pay" section** for the Receptionist, one row per paid year: 13th Month Pay, Cash Advance taken off, takes home, paid on, opening the same printout. Paid ones only. (Her Government Deduction Refund already shows on the Payslip that carried it.)
6. **Help** defines the bonus year on the Deferred Deductions guide (done with this plan); the Bonuses report and My Pay section get guides too.
7. **Phonebook → Staff:** the Receptionist and the Super Admin can edit Address, Contact Number, and the Emergency Contact's name, relationship and number. The staff member's own name stays read-only there. Edits change the Staff record itself and are audited with before and after; the Reliever Login still only reads. Help's Phonebook guide says so.

8. **Remove a handover on a closed day** (asked 2026-12-18). A handover pressed by mistake, with no money given, could not be removed once its day was closed, and Reopen day only shows for the current day. Cash → History → Remove now works for the Super Admin there too: `POST /cash/handovers/:id/remove {reason}` (`day.reopen`), refused once confirmed as received. It deletes the handover, raises the closed day's expected cash and moves its variance (the count stays), and shows under the day's Corrections. A Remove that could not work is no longer shown. Petty Cash Top-ups still need their day open.
9. **GCash Tip** (glossary; asked 2026-12-18). A Guest tipped by GCash, the Therapist got the cash from Sales Cash, and with nowhere to record it the desk pressed Hand over cash. Now Front Desk → Cash-outs → GCash tip: Therapist, amount, GCash reference. Stored as a `cash_outs` row, category `gcash_tip`, source `sales`, the reference kept in its purpose, so no migration. Refused above the Sales Cash in the shop; removable while its day is open. Day Close expects that much less cash and more GCash. Left out of Expenses, the Expenses report, Finance and the Dashboard's expenses; inside Daily sales' Paid out of cash, not its GCash in. The Super Admin sees each day's tips on Correct sales' Day Close card. A tip found after its day closed cannot be added yet.

**As built:**

- API: `GET /deferred-deductions` adds `openYear`, `pastYears` and `firstYear` (the go-live year); `GET /deferred-deductions/years/:year` gives a paid bonus year per person (deferred in the year, taken from weekly pay, owed when paid, taken by the bonus with its weeks, refund, left owing). `GET /bonuses/years` lists years with paid December pay. The `bonuses` report (Reports → Bonuses) takes the year as Jan 1 – Dec 31 and the Staff filter; each row keeps its bonus `id` for Print. `/me/pay` adds `bonuses`, paid only, built by the same `bonusBreakdown` as `GET /bonuses/breakdown`. `PATCH /phonebook/staff/:id` with the new `phonebook.staff_contacts` capability (Receptionist, Super Admin; not the Reliever), audited `staff.contacts_update`; a name or any other field is refused.
- Fixed on the way: a paid Year-end Bonus reprinted without its weeks (the breakdown cleared `deferredWeekStarts` once paid). It now lists the weeks that bonus took, from the deduction ledger just before and after it was paid.
- UI: the printout moved to `UI/src/pages/payroll/BonusPrint.tsx` (`YearEndPage`, `ThirteenthPage`, `usePrintOne`), shared by December pay, Reports → Bonuses and My Pay.

## 44. Minimum wage what-if report (`cr-28`)

**Status (2026-12-19), superseded by §45's status:** `cr-28` is merged (`main` `428c29f`) and deployed. `cr-27` (§43) is merged (`main` `4985e11`) and deployed; `cr-28` started from it. No migration (next is still 0050). 315 domain and 305 API tests pass; typecheck, lint and build are clean. Checked in a browser on a scratch copy of the local database, on laptop and phone sizes.

Asked 2026-12-18: a what-if report that compares Commission with a daily minimum, whichever is higher for the day.

- **Reports → Minimum wage what-if** (Super Admin; in Finance since §47): dates, Staff filter, By month, and a Daily minimum to try (empty uses Settings' Minimum Wage Rate). Days worked, Commission, Average per day, Top-up, Would be paid. Boxes above the table: profit now (Finance, same dates), top-up, profit after, Therapists a day now against what their Commission covers, and services each needs to reach the minimum.
- From Go-live every finished day clocked in is compared on its own. Before it only weekly totals exist, so the week is compared as a whole: that top-up is the least it could be, and the report says so.
- Left out: On-call Therapists, Relief Shifts, 13th Month Pay, holiday, overtime and night pay, and higher contributions. A short day counts as a whole day.
- **Explained in plain words** (asked 2026-12-18), written from the figures of the dates chosen: In short (the answer), What the numbers say (average day, services needed, best and slowest months and weekdays), What if fewer therapists worked each day (a table of rosters), What to do next (numbered), and Check these before deciding (DOLE, exemptions, costs left out). One Therapist gets a short version. Also in the Excel and CSV notes. Rosters are estimates: same Guests, shared in turn, each service at the day's average; a roster is only suggested when it leaves a profit and at most 1 day in 10 passes 5 services each.
- It changes no pay.
- API: `GET /reports/minimum-wage?from&to&staff&by=month&wage` (`API/src/modules/minimumWageReport.ts`); rules in `packages/domain/src/minimum-wage.ts`. Reports can now carry `summary` figures and `insights` (the explanation, built by `minimumWageInsights`).
- **Help and documents brought up to date** (asked 2026-12-18): one status table in §14.0, the reference sections (§3, §4, §6, §7) matched to what is built, ADRs 0003 and 0005 amended, and new Help guides: the weekly payroll, December pay, receiving a handover, which report to open, confirming expenses, stock at the shop, sending stock, and logins.
- **Cash → Petty cash lists what it was used for** (asked 2026-12-18): each petty Cash-out since the last Top-up, newest first, with its day and amount, their total, and what a partial Top-up left short. `GET /cash/summary` adds `pettyUsed`. A Top-up starts the list again.

**After merge and deploy:**

1. No Deploy DB is needed: there is no migration.
2. Open Finance → Minimum wage what-if (Reports before §47) with This year chosen. Days from Go-live on are compared one by one there.

## 45. Promo results, running a Promo again, and the Therapists' pay on Cash (`cr-29`)

**Status (2026-12-19).** Built on `main` `6652ad1`. Merged (`main` `3687382`) and deployed. Migration `0051_promo_weekdays`. The owner agreed to all of it on 2026-12-19. 333 domain and 320 API tests pass; typecheck, lint and build are clean. Checked in a browser on made-up local data.

Asked 2026-12-19: Happy Hours has ended. Can it run again for other dates, and can each run show whether it brought more Guests than regular days, by how much, whether it was a good choice, and whether and when to run it again, year on year?

**How it worked before**

- Settings → Promos → **Add promo** could run a Promo again with new dates. **Edit** overwrote the dates, percentage and hours of the old run; only the audit log (`promo.update`) kept them.
- A Sale keeps the Promo it used (`sales.discount_type = 'promo'`, `discount_ref` = the Promo's id) and its discount, and its Booking keeps `started_at`. Two runs sharing one Promo row can't be told apart by the Sale alone, so each run needs its own row.
- Promos had no weekday choice.
- Days before Go-live are Daily Summaries: Guests and money for the whole day, with no times and no Discounts by type. They can only support a whole-day comparison.
- Records start in January 2026, so a year-on-year comparison is possible from 2027, or earlier only if the owner has daily totals for 2025. Whether This year's records accepts an earlier year has not been checked.

**Built**

1. **Reports → Promo results** (Super Admin; in Settings → Promos since §47; `API/src/modules/promoResultsReport.ts`, rules in `packages/domain/src/promo-results.ts`). One row per Promo Run touching the dates chosen, each judged whole, with its verdict, the reasons and a table in words.
2. **Normal Day** (glossary): the same weekdays in the 4 weeks before, in the run's mix, without Holidays and other Promos' days; 8 weeks shown beside it. Needs two days of each weekday. Guests are counted as Services, as everywhere else.
3. **Did it pay?** Extra Guests over the run × what the shop usually keeps of a Guest after Commission, against the Discounts given, with the break-even. Discounts from before Go-live aren't recorded, so they are estimated from the days that have them, and said to be.
4. **Verdict:** too early to tell under 14 open days, or when the change is within the shop's usual ups and downs: the move that 4 in 5 ordinary stretches of the same length stayed within, over the year before. At least 8 such stretches are needed.
5. **Its hours** are compared only when every week before it has service times, so not for a run starting within 4 weeks of Go-live.
6. **When to run one again:** slowest weekdays and months of the last year. The same days a year earlier show by themselves once there are any. The Promo is new this year, so that starts in 2027.
7. **Run again** (Settings → Promos, on one that ended or is off) starts a new row on the same terms.
8. **Weekdays** on a Promo, every day by default (`promos.weekdays`, a JSON list, 0 = Sunday). Checked in `promoProblem`, so checkout, Catch-up and Correct sales all follow it.
9. **Locks:** with Sales, the weekdays and first day are fixed besides the terms §46 fixed; the last day can move until the run is over, never to before its last Sale.
10. **Cash → Pay week, under Therapists:** net pay due, fully paid, partly paid, unpaid (nothing received yet) and what is needed to complete payroll, against the Sales Cash in the shop (`payrollProgress`). Net pay only. The Receptionist sees it; a Reliever sees only the badge.
11. Help: Run a promo again, How much is still needed to finish payroll (not for the Reliever Login), and the checkout, payroll, handover and report guides follow.
12. **Phonebook** opens on Staff, which is now the first tab.
13. README has Technical details. The Super Admin's email is a placeholder everywhere but `API/wrangler.toml`, which needs the real one. The admin script now asks for the email every time, with no default.

**After merge and deploy:**

1. Done 2026-12-19: health reports `0051_promo_weekdays`.
2. Done 2026-12-19: the owner confirmed Happy Hours' first and last day on production are correct.
3. Open Settings → Promos → Results (Reports → Promo results before §47) and Cash → Pay week.

## 46. One way to correct a past Sale and its closed day (`cr-30`)

**Status (2026-12-19).** Built from `main` `428c29f`, before `cr-29` (§45). Merged (`main` `6652ad1`) and deployed. Migration `0050_on_call_differences`. 320 domain and 315 API tests pass; typecheck, lint and build are clean. Checked in a browser on made-up local data.

Asked 2026-12-19, after an architecture review: nine corrections each moved a closed day's cash in their own copy of the same code, and the copies disagreed.

1. **One closed-day step** (`applyCorrection`, `API/src/lib/corrections.ts`) for start time, Service, Added time, remove Service, add Service, payment method, Payroll or a Cash Advance not from the shop's cash, and a handover removed. Expected cash and GCash move, the count never does, and the variance follows (`movedDay`, `packages/domain/src/day-close.ts`). Correct room moves no money and is not part of it. The Correct sales routes moved from `sales.ts` to `API/src/modules/corrections.ts`, same paths.
2. **Preview before saving.** Every correction takes `preview: true` and answers with the Sale, the day and any On-call Difference before and after, worked out by the same code that saves, and a `token`. Saving sends it back as `previewed`; if the Sale or the day changed meanwhile the answer is 409 `preview_stale` and the page shows the new figures. The pages do no sums of their own (`UI/src/components/CorrectionForm.tsx`).
3. **Correct count is offered, never filled in**, when a correction leaves the day short or over. It has its own amount and reason.
4. **A Sale keeps the Promo and percentage it was sold with**, even if the Promo was since re-dated or switched off, while the real Service and start time still qualify. A Sale with no Discount can still pick up a Promo it missed.
5. **On-call Difference** (glossary). When a correction changes the Commission of an On-call Therapist the Day Close already paid, that day's Cash-out stays as recorded. More owed: the Front Desk shows it (`GET /on-call-pay`), and Paid (`POST /on-call-pay {staffId, day, amount}`) records a Cash-out today from Sales Cash with `for_day`. Overpaid: shown to the Super Admin, never collected. Closing a reopened day again settles it. Only corrections made after this is live count.
6. **Draft Payrolls update themselves** when a correction changes their week. An approved Payroll still blocks a change of Commission.
7. **A Promo with Sales keeps its terms:** Service, percentage and hours are fixed (409 `promo_used`); name, dates and Active can change. `GET /promos` adds `used`. §45 also fixes its weekdays, its first day and, once the run is over, its last day.
8. Correct payment takes several lines in one request (`lines: [...]`); the old one-line form still works.
9. Tests: `API/test/corrections.test.ts`, and `movedDay` and `differenceAfterClose` in the domain. Help has two new guides.

Left out: GCash Tips recorded late, Relief pay on the Income Statement (added in §55), Promo results (§45).

**After merge and deploy:**

1. Done 2026-12-19: health reported `0050_on_call_differences`.
2. Done 2026-12-19: `cr-29` rebased onto `main`.

## 47. Pay reports in Finance, Promo results under Promos, busy hours for the desk, and the Vault Code (`cr-31`)

**Status (2026-12-19).** Built on `main` `3687382`. Merged (`main` `3002717`) and deployed. Migration `0052_vault_code`, and one optional Worker secret, `VAULT_KEY`, for a shop with a vault. The owner agreed to all of it on 2026-12-19. 334 domain and 324 API tests pass; typecheck, lint and build are clean. Checked in a browser on scratch local data.

**Built**

1. **Finance** has four tabs: Overview (percentage tax and income statement), Payroll, Bonuses and Minimum wage what-if. The three left Reports. Expenses and Inventory stay there: like the others, they show what happened in the shop.
2. **Settings → Promos** has two views, Promos and Results. Each finished promo shows its verdict, which opens its results. Promo results left Reports.
3. The reports themselves and `/reports/:name` didn't change. `ReportView` shows one report on any page; `REPORT_HOMES` says which live elsewhere, and old `/reports?r=…` links go there with their dates and filters.
4. **Services by time of day** is open to the Receptionist and the Reliever Login, for any dates, starting on this month. It has only counts, no money and no names. The Reliever's other reports stay on today only.
5. **Vault Code** (glossary). The Super Admin enters it under Settings → Business. They and the Receptionist see it on Cash for 30 seconds after typing their own login password (`vault.view`). The Reliever Login never does: it is shared, so every Reliever would know the code for good.
6. The code is kept encrypted (AES-GCM) with `VAULT_KEY`, in its own table, so no copy of the database holds it in readable form. A copy used with another key says the code can't be read.
7. Each look, change and wrong password is in the audit log, never the code. The last 10 show under Settings → Business.

8. The vault is optional, since not every shop has one. Cash shows nothing about it until a code is saved, and Settings → Business only says what to set up while the key is missing.

**Deploying, for a shop with a vault:** set `VAULT_KEY` on the Worker `massage-spa-api` as a **Secret** (at least 32 random characters; a plain-text variable would be removed by the next deploy). If the key is lost or changed, set a new one and enter the code again.

**After merge and deploy:**

1. Done 2026-12-19: health reports `0052_vault_code`.
2. With a vault: set `VAULT_KEY`, then enter the code under Settings → Business and check it on Cash.

## 48. The Vault Code as a button on Cash, the cash count moved to Go-live, and unsold cards sold on paper (`cr-32`)

**Status (2026-12-19).** Built on `main` `3002717`. Merged (`main` `bcbbf22`) and deployed. No migration. 334 domain and 325 API tests pass; typecheck, lint and build are clean. Checked in a browser on scratch local data.

The Vault section on Cash took too much space. It is now a **Vault Code** button with an eye icon at the top of the page, which opens a small window asking for one's own login password. The rules of §47 are unchanged: 30 seconds, every look recorded, no button until a code is saved, never for the Reliever Login. Closing the window forgets the code.

**Count sales cash in the shop** moved from Cash to Settings → Hidden pages → Go-live. It sets where the running Sales Cash starts, and was needed once, on 2026-11-09. Day Close's count corrects the figure from then on, and a second count here replaces it, which can hide missing cash. Counts already saved, the figures and `POST /cash/opening` are unchanged.

**Vouchers → Go-live count** can now mark cards listed as unsold at the shop as sold on paper, used or not, for cards sold before the system that were counted as stock. `POST /vouchers/import` answers 409 `unsold_cards` with the serials until the owner confirms (`unsoldWereSold`). No sale, payment or Royalty is recorded; the cards then behave like any paper Voucher. Cards sold through the system, cancelled, or not yet received are still refused.

## 49. Vouchers used in the Payments report (`cr-33`)

**Status (2026-12-19).** MERGED (`main` `a4ed6e6`) and deployed 2026-12-22. No migration. 334 domain and 326 API tests pass; typecheck, lint and build are clean. Checked in a browser on scratch local data.

Reports → Payments left out Services paid for with a Voucher. Each Voucher used is now a line: Payment says Voucher, and the Reference number is its serial. The amounts stay empty and out of the totals, because the money was counted on the day the Voucher was sold. The Payment filter has Voucher used. Anything else paid at the same checkout, by cash or GCash, keeps its own line.

## 50. Requested Services cost a Rotation place, and the booking form names who is next (`cr-33`)

**Status (2026-12-21).** MERGED (`main` `a4ed6e6`) and deployed 2026-12-22. No migration. Checked in a browser on scratch local data.

The owner changed two Rotation rules (2026-12-21). A Requested Therapist now goes to the back once done, like any other Service: `ServiceTurn` has no `requested` flag any more. An LMT's priority ends with their first finished Service, requested or not, and they go to the back of the list as it stands. Therapist Changes, Added Services, cancellations and No-shows are unchanged.

New walk-in's Requested therapist box no longer says Next in Rotation. Its first choice names whoever is next now (`next` from `/front-desk`), as "Name (next, not asked for)"; with no one free it says so. A booking for later, and moving one, say "whoever is next when the guest arrives", since the next therapist then can't be known yet.

## 51. Home Service (`cr-33`)

**Status (2026-12-21).** MERGED (`main` `a4ed6e6`) and deployed 2026-12-22. Migration `0053_home_service`. 342 domain and 330 API tests pass; typecheck, lint and build are clean. Checked in a browser on scratch local data: booking, leaving, back, a changed checkout with a Senior and extra time, Did not pay, the tag on the next booking, and the Home Service page.

Services at a customer's house or building, booked on the Front Desk (**Home service**) by call or message for a set time. Rules settled with the owner on 2026-12-21:

- One trip goes to one address, with one or more Guests, each with their own Service, length and Therapist. The trip records the customer (saved as a Guest Record with their address), contact number, address and notes.
- The price is twice the Regular Price; extra time is twice the normal Top-up. Senior and PWD Discounts apply to the doubled price; Promos and Vouchers can't be used.
- Commission is the usual rate (Holiday rates too) on the doubled price less a doubled Owner's Set-aside.
- Royalty counts the Regular Price: half of what was paid for the Service, less one Set-aside (`ROYALTY_AMOUNT` in `expenses.ts`).
- Booked Therapists are held from 30 minutes before the time until the Service ends plus 30 minutes, like a named reservation; other bookings and trips can't overlap it.
- **They left** records the Fare Money given from Sales Cash (a `home_fare` Cash Transfer); the Therapists are busy until marked back and each loses a Rotation place.
- Checkout, once all are back, records what was really done (lines can change, be added or removed), the Commute charged (default: the fare given) and fare brought back unspent. The payment covers the Services and the Commute. A second `home_fare` transfer of −(fare back + Commute paid in cash) brings Sales Cash right; a Commute paid by GCash adds to the expected GCash at Day Close. The Commute is not in Sales, Expenses, Commission or Royalty.
- A customer who backs out at the door pays the full doubled price as booked plus the Commute; it counts as Services given.
- **Did not pay** records an Unpaid Cancellation: each line becomes a sale with the `unpaid` Discount (Real FOC), Commission still earned, and the Guest Record tagged (`guests.unpaid_flag_at`). The desk sees a red tag; Needs Attention lists it until the Super Admin clears it on the Home Service page.
- A checkout is undone as a whole trip (**Undo checkout**, open day only); voiding one of its sales, and the closed-day corrections that re-price a Service, are refused. Correcting a payment is allowed.
- Day Close is blocked while a trip of that day is booked, out or back.

Tables `home_trips`, `home_trip_lines`, `home_trip_staff`; `home_trip_id` on bookings, sales and cash transfers. Checkout writes one done booking and one sale per line, so reports, payroll and Commission need no other change. `/home-service` lists past trips.

**Reports mark Home Services** (owner, 2026-12-21). A row that is one Service or payment carries a teal **Home service** tag (`tagKey` in the domain; a download writes it in brackets after the value): Payments, Therapist Commission, Discounts and FOCs (Home Services on their own line under each kind) and Services by start time (their own lines, counted at the time booked at the house). Reports that add up by day or Therapist (Daily sales, Sales per therapist, Guests per day) get no Home service column: the owner wants them kept narrow (2026-12-21). Payroll, Bonuses, Minimum wage, Promo results, Inventory and Expenses have no Service rows; Therapist Changes never holds a Home Service.

## 52. A Relief Shift left between two payslips by a role change (`cr-34`)

**Status (2026-12-22).** MERGED (`main` `32d57c7`) and deployed 2026-12-22. No migration. 343 domain and 332 API tests pass; typecheck, lint and build are clean. Payslip checked in a browser on scratch local data.

Asked 2026-12-21: a Therapist who covered the front desk became the Receptionist from a Monday. The Relief Shift on the Sunday before was paid nowhere. The Therapist Payroll for the week ending that Sunday was released without it, and the first Receptionist Pay Week, which starts that Sunday (ADR 0007), showed the day as "Another role on this day", which can't be marked paid. A time record can reach a week whose Payroll is already released through a Merge (§38) or a late entry. The released Payroll stays as it is.

1. **Where it is paid.** On a Receptionist Pay Week, a day of the person's Therapist role with a closed Relief Shift is paid on that Receptionist Payroll when the Therapist Payroll covering the day is released, or partly handed over (so it can't go back to draft), and has no Relief pay on that day. Relief pay is worked out as on a Therapist Payslip (`reliefDay`: the Minimum Wage Rate under the Receptionist's shift rules, late and undertime off, Overtime and Holiday premiums added, no Rest Day premium). Generating the Receptionist week again picks it up. `reliefLeftOut` in `API/src/modules/payroll.ts`.
2. **Never twice.** While the Therapist week is not generated, a draft, or approved with nothing handed over, the day stays "Another role on this day" and the Therapist Payroll pays it as before. A released Therapist Payroll that has the Relief Shift keeps it, and the Receptionist Payroll pays nothing on that day. Released Payrolls are never generated again, so neither side can take it a second time.
3. **On the Payslip.** The day (`reliefFromAnotherRole` in `@spa/domain`) pays only the Relief pay: not basic pay (so not in 13th Month Pay), not a day present, Government Deductions unchanged. It keeps how the pay was worked out (`relief`), and the Payslip shows it as "Relief Shift (front desk) · as a Therapist" with its late / undertime and Overtime, a "Relief pay (front desk)" earning line, and a note on how it is paid. The Income Statement counts it with the Receptionist's pay on that day, as it sums each day's total.
4. "Pay this day" is no longer offered on a day of another role: the API always refused it (409 `other_role`).
5. Tests: API `employment.test.ts` (paid on the Receptionist Payroll after a released Therapist Payroll left it out; stays on the Therapist Payroll while it is not generated, a draft or approved; not paid again after the Therapist Payroll is released with it), domain `payroll.test.ts`. Help: the role-change guide. ADR 0011 updated.

**Pick up here:** after merge and deploy, open the Receptionist Draft for the week that starts on the Sunday before the change and generate it again; the Sunday then shows Relief pay. The Sunday's time record must be marked Relief: an unmarked one stays unpaid, and Time Records can't be changed while the Therapist Payroll for that week is approved or released.

## 53. The Receptionist's own pay, Returns, and reports on small screens (`cr-35`)

**Status (2026-12-22).** MERGED (`main` `c448310`) and deployed 2026-12-22; production health `0054_stock_returns`. Migration `0054_stock_returns` (next `0055`). 680 tests pass (345 domain, 335 API); typecheck, lint and build pass. Tried in the browser at phone and tablet widths; not tried in Safari.

Settled with the owner on 2026-12-22:

1. **The Receptionist takes their own pay from Sales Cash.** My Pay lists approved Payslips as well as released ones, tagged Not yet released, Partly released (with what is left) or Released; drafts stay hidden. Once approved, they record taking all or part of it on any day, with their login password (`POST /me/payslips/:id/take`). It is a normal Release from the shop's cash, so Cash history, the handover amount and Day Close follow. Never more than is owed or than the Sales Cash in the shop; a notice, not a block, when the Therapists' Payroll would run short.
2. **Mistakes.** They remove their own payment until its Business Day is closed (`DELETE /me/pay-releases/:id`); after that only the Super Admin, with a reason (`POST /payroll-releases/:id/remove`, which works for any payment and any day). The pay is owed again and the CA Repayment is undone.
3. **Reminders.** From Monday, Needs attention says when last week's Receptionist Payroll isn't generated; a draft was already listed. The Front Desk shows "Your pay is ready" beside Hand over cash.
4. **Consumables count as used once Received.** The Use button is gone; receiving a Turnover of a Consumable writes its Use (`use-<turnover id>`) in the same batch. They can't be counted at the shop in an Opening Count. Migration `0054` marks used, once, whatever was still counted at the shop. A Consumable received by mistake: the Super Admin removes that Use, then returns it.
5. **Low is about Storage**, for every Item Kind, not about the shop. The levels were set for the shop, so some may need changing.
6. **Returns.** A Reusable Supply or Equipment goes back to Storage with a quantity and reason (`stock_returns`). It leaves Shop Stock when sent and reaches Storage when the Super Admin confirms it; any that didn't arrive are the shop's again. One the Super Admin records is confirmed at once.
7. **Reports.** While the menu is folded (under 1280px), Reports and Finance choose the report from a dropdown with its description. Discounts & FOCs and the Expenses report moved to Finance; old links still work. A wide report table scrolls sideways inside its box on a phone (§28 had taken such boxes out), so the page itself fits. The Inventory report sorts by Item (A to Z at first), Last taken out and On hand now, and downloads follow.
8. **Date boxes** should no longer overlap in Safari on iPhone and iPad (to be checked on both): `index.css` takes off Safari's own style, which ignored the box's width.
9. **App icon.** A yellow and gold lotus, drawn after the picture the owner chose (`UI/public/favicon.svg`, with PNGs for older browsers and the Home Screen). The business logo stays in the header, on the login page and on Payslips, but is no longer the tab icon.

**Pick up here:** §54. The owner's checks were done on 2026-12-23. The deploy marked any Consumables still counted at the shop as used, once (`stock_outs` ids starting `use-0054-`).

## 54. Paged Voucher lists and a status filter (`cr-36`)

**Status (2026-12-23).** Merged (`main` `7ffb1f7`) and deployed. No migration (next `0055`). 684 tests pass with §55 (345 domain, 339 API); typecheck, lint and build pass. Tried in the browser at desktop, tablet and phone widths on made-up data.

Asked by the owner on 2026-12-22, because both lists on the Vouchers page only get longer:

1. **Voucher sales** shows the latest 5 sales in the chosen dates, with Previous and Next. `GET /voucher-sales` is always paged (`page`, default 1) and returns `total`, `page`, `pages`, `pageSize`. The old limit of 200 sales is gone.
2. **Look up a card** shows 10 cards a page, in serial order. `GET /vouchers` is paged only when `page` is given: selling and checkout still ask for every match of one Service (up to 500).
3. **Status filter** on Voucher sales, between the dates and the search (`use`, `VOUCHER_SALE_FILTERS` in `@spa/domain`): All used up (N of N), Partly used (x of N), Unused (0 of N). It filters every sale in the dates, not just the page shown. A cancelled sale has no Vouchers left, so it shows only under Any status.
4. Changing a filter goes back to page 1. A page past the end shows the last one.
5. `Pager` in `UI/src/components/ui.tsx` is shared with the Guests page, which had its own copy.
6. **Unsold cards at the shop** is counted by the database per Service (`GET /vouchers/unsold-counts`). The page used to count a list that stops at 500 cards, so the numbers would have been too low with more than 500 unsold cards in all.

**Pick up here:** §55.

## 55. All pay in Costs, and Payroll payments (`cr-36`)

**Status (2026-12-23).** Merged (`main` `7ffb1f7`) and deployed with §54. No migration (next `0055`). 684 tests pass (345 domain, 339 API); typecheck, lint and build pass. Tried in the browser at desktop and phone widths on made-up data.

Asked by the owner on 2026-12-22, who could not find pay that was not paid from the shop's cash. It was only on the Payslip.

1. **Costs were missing some pay.** The Income Statement now has **Relief pay** (a Therapist's Relief Shifts, an Outside Reliever's weekly Payroll, and Relief pay given out as a Cash-out, which was already counted) and **Payroll adjustments**. Relief pay by Payroll counts on the day worked, by Cash-out on the day paid, and an Adjustment on the last day of its Pay Week. Past periods that had these show less profit than before, and so do the Dashboard, the minimum wage what-if and the Year-end Bonus suggestion, which use the same figures.
2. **A Government Deduction Refund is not a cost.** It is an Adjustment on the Payroll, but it gives staff back their own money, and the pay it came from is already counted.
3. **Dashboard.** Payroll adds "Relief and adjustments" when there is any. "Cash in vs out" is still what was handed over (`payEarned` in `statementFor` is what it takes out of the costs first).
4. **Finance → Payroll payments** (`GET /reports/payroll-payments?source=shop|other&staff=`, Super Admin only): each payment, newest first, with its Pay Week, whether it came from the shop's cash, and a link to the Payslip. Two totals at the top. A Payroll released before payments were recorded one by one (`0037`) shows as one payment. It is a record only and changes no figures.
5. **Report tables on a phone** no longer stretch the page. §53 meant them to scroll in their own box, but wide ones (Payroll) still widened the page.

**Pick up here:** §56.

## 56. The same Guest saved twice (`cr-37`)

**Status (2026-12-24).** Merged (`main` `be87dc1`) and deployed. Migration `0055_guest_duplicates` (next `0056`); health keeps saying `0054_stock_returns` until `0056` is live. 691 tests pass (348 domain, 343 API); typecheck, lint and build pass. Tried in the browser on made-up data: booking and walk-in at desktop and phone widths, Possible duplicates, and adding in the Phonebook. Voucher sales were tried with §57. Home Service and checkout use the same `GuestPicker` but were not tried by hand.

Asked by the owner on 2026-12-23: the Guests page had many repeated names. The picker listed matches while typing, but saving a new record was the default and nothing warned about it.

1. **Asked before saving.** When a saved Guest has the typed name or phone (`guestMatch`: capitals, accents and spaces do not count; 0917, 917 and +63 917 are the same number; the whole name must match), `GuestPicker` asks "Is this the same guest?" with each one's phone, last Visit and Visits. The form is held until it is answered. A record that is not to be saved needs no answer. Last Visit is worked out from paid Bookings, so picking the record is all it takes.
2. **The API holds it too:** `saveGuest`, and `POST /guests` from the Phonebook, answer 409 `same_guest` unless `differentGuest` is sent. The matches come from `GET /guests/matches?name=&phone=`.
3. **A new phone** typed for a picked Guest is saved on the record only when ticked (`savePhone`): ticked by default if the record has none.
4. **Possible duplicates** on the Guests page (Super Admin; `GET /guests/duplicates`, 5 groups a page): records linked by the same name or phone. Pick the one to keep, then Merge or Not the same person (`POST /guests/:id/not-same`, table `guests_not_same`). Nothing merges by itself.
5. **Merging left things behind.** It did not move Home Services or an Unpaid Cancellation, so the warning was lost. It now moves both, and the migration repairs merges already made. A record with only a Home Service can no longer be deleted; the delete used to fail.
6. The Guests table scrolls in its own box on a phone, so it no longer widens the page.

**Pick up here:** §57. The owner goes through Possible duplicates.

## 57. Standard Vouchers (`cr-38`)

**Status (2026-12-31).** Merged to `main` as `8c4977c` and deployed. Migration `0056_standard_vouchers` (next `0057`). 694 tests pass (349 domain, 345 API); typecheck, lint and build pass. Tried in the browser on made-up data: endorse, receive, sell, look up, cancel and the card code; the Sell form also at phone width. Using one at checkout is covered by tests only.

Asked by the owner on 2026-12-24: vouchers for combos and other Services, on one plain card, without 5+1. The owner chose to have the Service picked when the card is sold, not when it is used, so the price always matches and there is no balance or difference to settle.

1. **One stack of cards for everything.** `vouchers.is_standard`, with `service_id` empty until the sale sets it. Any offered Service or combo with a price can be sold on one, whether or not it is ticked "Sold as a voucher". One Service per sale.
2. **No 5+1:** `voucherOrder(…, standard)` gives none free. Service cards keep it.
3. **After the sale** it is like any Voucher: only for that Service, used once, no expiry; Commission, Royalty and reports are unchanged. The refusal at checkout now names what the card is for. Cancelling the sale the same day empties its Service again.
4. **Card code** in Settings → Services (pay rule `standard_voucher`, `NTL-GV` to start). It can't be the same as a Service's code, checked both ways. An Endorsement with no Service is for Standard cards.
5. **Migration.** Both `vouchers` and `voucher_endorsements` are rebuilt, since SQLite can't make a column optional. Both are copied before the old ones are dropped; checked on 736 made-up cards with foreign keys on.

**Pick up here:** the owner merges `cr-38` and deploys; health should then report `0056_standard_vouchers`. Then: check the card code, print, and endorse the first range.

## 58. Front Desk layout, Holidays and phones (`cr-39`)

**Status (2026-12-31).** Built on `cr-39`, from `main` `8c4977c`; not merged or deployed. No migration (next `0057`). 697 tests pass (351 domain, 346 API); typecheck, lint and build pass. Tried in the browser on made-up data at 390 px (iPhone 13) and 1440 px; not yet on a real iPhone.

Asked by the owner on 2026-12-31 and agreed on prototypes first: the app was unreadable on a phone, which is often the only way to check or fix something urgently.

1. **Finished today** has the last one finished on top (`lastFinishedFirst`). One not checked out is highlighted where it falls, not moved up.
2. **Holidays.** `GET /front-desk` gives today's `holiday`. The page's name and date sit in a bright block saying Regular Holiday or Special Holiday, with its name. "Special Day" is now "Special Holiday" everywhere; pay does not change.
3. **Laptop:** Rooms beside the Rotation; below them, the cash box beside Waiting and Finished. While a handover is due, a red Hand over button also shows at the top.
4. **Phone Front Desk** (`PhoneDesk.tsx`): Needs you now first, each with its button, then folded sections with counts, and New walk-in, Book and More always at the bottom. Tapping a room opens its actions.
5. **Phone, everywhere:** the menu fills the screen with Front Desk, Correct sales, Payroll and Cash on top; windows fill the screen with their buttons always in view; boxes are 16 px, so Safari no longer zooms in.
6. **Pages rebuilt for a phone:** Cash, Correct sales, Payroll, Time Records and Dashboard. A table with the class `stack` (`index.css`) turns each row into a card; a cell names itself with `data-l`. Any other table scrolls in its own box. Payroll's tabs are one list on a phone, and a time record is one short row with Correct and Remove behind Change….
7. **Tests:** `sales.test.ts` failed on a Holiday that raises Commission and on the day after it. It now runs without Holidays.

**Left for `cr-40`:** a proper phone layout for the other pages (Vouchers, Guests, Inventory, Expenses, Reports, Finance, Settings, and the December pay and Deferred Deductions tabs). They fit the screen now, but their tables scroll sideways.

**On hold:** a change to where an LMT goes in the Rotation, until the owner confirms it.

**Pick up here:** the owner merges `cr-39`, deploys and tries it on the iPhone.
