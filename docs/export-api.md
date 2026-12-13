# Export API for Assemble Data

*Built 12 Dec 2026. This is the contract. Its twin is §14 of `docs/finance-phase-2.md` in the `assemble-data` repo;
the two say the same thing from "Auth" down, so change both in the same sitting.*

Assemble Data (`data.assemblechurch.com`) is Assemble Church's finance and data platform. The church owns the
building; the Assembly Rooms is the business that runs it, and Nexus is the Rooms' own system. Assemble Data treats
**Nexus as the source for everything Assembly Rooms**: the Rooms' Monzo, Stripe and Square lines with their history,
what each line was (the explanation the Rooms' team gives it here), the monthly P&L and the bookings. It pulls them
through this read-only API and maps them onto its own ledger; it never writes back.

Why Assemble Data doesn't read Monzo itself: Monzo's API makes the account holder re-approve every 90 days and, after
the first five minutes of each approval, returns only the last 88 days of transactions. Nexus already holds the
history and the Rooms' team keeps it approved because this ledger depends on it.

Code: routes in `src/app/api/export/{ping,transactions,balances,pnl,bookings}/route.js`, the token check and JSON
helper in `src/lib/export/auth.js`, the paging cursor in `src/lib/export/cursor.js`, the explanation rules in
`src/lib/export/explain.js` (tested in `tests/unit/export-explain.test.mjs`), queries in `src/db/queries/export.js`.
Paging uses the index `bank_transaction_venue_updated_idx (venue_id, updated_at, id)`. The consumer is
`apps/worker/src/jobs/nexus.ts` in `assemble-data`.

The token is `NEXUS_EXPORT_TOKEN` in the App Platform spec (a SECRET env var) and, on the Assemble Data side, in the
Nexus connection's credentials. To rotate it: make a new one, put it in the spec, then update the connection there.

### Auth

`Authorization: Bearer ${NEXUS_EXPORT_TOKEN}` (App Platform env var on Nexus; pasted into Connections → Nexus here).
Compared in constant time. Read-only. Scoped to Nexus's current venue. `401` on a bad token, `503` when the token is not
configured. Every response is JSON with `Cache-Control: no-store`.

Amounts are integer pence (`*_minor`), times are ISO 8601 UTC. Nexus's own columns are `*_cents`; the export renames.
A bad query parameter (cursor, `end`, a booking window) is a `400 { error }`. App Platform's edge replaces a `503` from
the app with its own HTML page and status `504`, so treat any non-JSON `5xx` as "Nexus unavailable or the token not
configured" and retry later.

Nexus's bank accounts (12 Dec 2026): **Monzo** (`monzo`, the Rooms' current account), **Stripe** (`stripe`) and
**Square POS** (`square`). Square is treated as a bank account like Stripe: its card takings, fees and payouts are
lines too.

### `GET /api/export/ping`

```json
{
  "venue": "Assembly Rooms",
  "accounts": [{ "id": "…uuid…", "label": "Monzo · Current", "provider": "monzo", "currency": "GBP", "last_synced_at": "2026-12-12T02:10:00Z" }],
  "transactions": 4120,
  "explained": 3890,
  "latest_transaction_at": "2026-12-11T18:02:00Z"
}
```

`explained` counts lines whose explanation is not `null` (see below). `latest_transaction_at` is the latest
`transaction_time` (else `settled_at`), `null` when there are no lines. `accounts` lists active accounts only.

### `GET /api/export/transactions?cursor=<opaque>&limit=500`

Every `bank_transaction` of the venue, oldest change first, ordered by `(updated_at, id)`. `limit` 1 to 500, default
500. `cursor` is opaque (base64url of `"<updated_at ISO>|<id>"`); omit it for the start. `next_cursor` is `null` when
the page was the last. Because the order is by `updated_at`, a line the Rooms' team re-explains comes round again:
the puller upserts.

```json
{
  "items": [
    {
      "id": "…uuid…",                              // Nexus bank_transaction.id, stable
      "external_id": "tx_0000AbCd…",               // Monzo id, or Stripe "txn_…" / "txn_…#fee"
      "bank_account_id": "…uuid…",
      "account_label": "Monzo · Current",
      "source": "monzo",                           // monzo | starling | revolut | stripe | square
      "direction": "OUT",                          // IN | OUT
      "amount_minor": 4500,                        // always positive; direction gives the sign
      "currency": "GBP",
      "counterparty_name": "Sparkle Cleaning Ltd",
      "reference": "INV 2231",
      "transaction_time": "2026-12-09T10:12:00Z",  // the customer-facing time; may be null
      "settled_at": "2026-12-09T10:12:00Z",
      "is_transfer": false,
      "is_church_transfer": false,
      "updated_at": "2026-12-10T08:00:00Z",
      "explanation": {
        "type": "expense",
        "category_key": "cleaning",
        "category_name": "Cleaning",
        "ref": null,
        "description": "Weekly clean"
      }
    }
  ],
  "next_cursor": "MjAyNi0xMi0xMFQwODowMDowMC4wMDBafC4uLg"
}
```

### `explanation`

Worked out from the row, in this order (first match wins):

| Condition | `type` | `category_key` / `category_name` | `ref` | `description` |
|---|---|---|---|---|
| `is_church_transfer` | `church_transfer` | – | – | "Transfer to the church" |
| `is_transfer` | `transfer` | – | – | "Between the Rooms' own accounts" |
| `source` in (stripe, square) and `category_uid` in (`stripe_fee`, `square_fee`) | `psp_fee` | – | – | "Stripe fee" / "Square fee" |
| `source` in (stripe, square) and `category_uid` in (`payout`, `transfer`) | `payout` | – | – | "Payout to the bank" |
| `matched_to_type = tenancy_invoice` | `tenancy_invoice` | – | invoice `reference` | the tenancy's organisation name, else the tenancy label |
| `matched_to_type = booking_payment` | `booking_payment` | – | booking `reference` | the booking's organisation name, else "Individual booking" |
| `matched_to_type = ticket_order` | `ticket_order` | – | order `reference` | the event title |
| `matched_to_type = manual_invoice` | `manual_invoice` | – | invoice `reference` | organisation name, else `customer_name` |
| `matched_to_type = expense` | `expense` | `expense_category.key` / `.name` (null if the expense has no category) | – | `expense.description` (+ ` · <supplier_name>` when set) |
| `matched_to_type = recurring_cost_item` | `recurring_cost_item` | `recurring:<item.type>` / `item.label` | – | `item.label` |
| `matched_to_type = stripe_orphan` | `stripe_orphan` | – | – | "Card payment with no order behind it" |
| otherwise | `null` | | | |

Every non-null `explanation` has all five keys; those the table leaves blank are `null`. Because `is_transfer` comes
first, a Stripe or Square payout that Nexus has flagged as a transfer between the Rooms' own accounts reads `transfer`,
not `payout`; both map to `transfer` here.

Hirers who are individuals are never named: the export says "Individual booking". Organisations are named. A Nexus
CRM organisation whose kind is `individual` counts as an individual everywhere in the export (it is never used as a
name: tenancy invoices fall back to the tenancy label, manual invoices to `customer_name`, bookings to "Individual
booking").

### `GET /api/export/balances`

```json
{
  "accounts": [
    { "id": "…uuid…", "label": "Monzo · Current", "provider": "monzo", "currency": "GBP", "cleared_minor": 1234500, "effective_minor": 1234500, "pending_minor": 0, "captured_at": "2026-12-12T02:10:00Z", "last_synced_at": "2026-12-12T02:10:00Z", "last_sync_error": null },
    { "id": "…uuid…", "label": "Stripe", "provider": "stripe", "currency": "GBP", "cleared_minor": 48000, "effective_minor": 48000, "pending_minor": 0, "captured_at": "2026-12-12T02:10:00Z", "last_synced_at": "…", "last_sync_error": null }
  ],
  "combined": { "cleared_minor": 1282500, "effective_minor": 1282500, "pending_minor": 0, "currency": "GBP", "captured_at": "2026-12-12T02:10:00Z", "account_count": 2 }
}
```

From `listBankAccounts` + `listLatestBalanceSnapshots` + `getCombinedLatestBalance`. Active accounts only. An account
with no balance snapshot yet has `cleared_minor`, `effective_minor`, `pending_minor` and `captured_at` `null`;
`combined` is `null` when no account has one.

### `GET /api/export/pnl?months=12&end=YYYY-MM`

`months` 1 to 24 (default 12); `end` defaults to the current month. Nexus's `listMonthlyPnlForRange`, trimmed:

```json
{
  "months": [
    {
      "ym": "2026-11",
      "income": { "tickets": 0, "tickets_gross": 0, "stripe_fees": 0, "bookings": 182000, "pos_net": 0, "manual": 0, "manual_invoices": 0, "tenancy": 310000, "tenancy_issued": 310000, "total": 492000 },
      "cost_of_delivery": 61000,
      "cost_of_delivery_breakdown": { "expenses": 61000, "pos_cogs": 0, "organiser_payouts": 0 },
      "fixed": { "utilities": 90000, "staff": 120000, "mortgage": 150000, "mortgage_extra": 0 },
      "business_net": 311000,
      "building_net": 71000,
      "ministry_net": 71000,
      "cash_in_net": 480000,
      "outstanding": { "total": 42000 },
      "psp_held": { "total": 48000, "by_provider": { "stripe": 48000, "square": 0 } }
    }
  ],
  "available_to_transfer": { "cumulative_available": 1800000, "transferred_to_church": 1500000, "available_to_transfer": 300000, "month_count": 18 },
  "recent_church_transfers": [{ "id": "…", "amount_minor": 100000, "settled_at": "2026-12-01T09:00:00Z", "reference": "Church gift Nov" }]
}
```

Pass `outstanding` (today `{ tenancy, manual, bookings, total }`) and `psp_held` through as Nexus returns them (shapes
may gain fields). `available_to_transfer` covers every month since the Rooms began, up to the current month,
whatever `end` is. A bad `end` is a 400.

### `GET /api/export/bookings?from=YYYY-MM-DD&to=YYYY-MM-DD`

Window `[from, to)` in Europe/London, at most 62 days, default today to today + 14.

```json
{
  "pending_count": 3,
  "outstanding_minor": 125000,
  "month": { "ym": "2026-12", "booking_income_minor": 182000 },
  "segments": [
    { "starts_at": "2026-12-13T18:00:00Z", "ends_at": "2026-12-13T22:00:00Z", "room": "Main Hall", "booking_reference": "BK-0412", "status": "confirmed", "hirer": "Newark Choral Society" }
  ],
  "events": [
    { "starts_at": "2026-12-14T19:30:00Z", "title": "Christmas Jazz Night", "status": "published" }
  ],
  "recent": [
    { "reference": "BK-0415", "status": "pending", "total_minor": 36000, "submitted_at": "2026-12-11T14:00:00Z", "hirer": "Individual booking" }
  ]
}
```

`hirer` is the linked organisation's name (unless its kind is `individual`), else the booking customer's
`organisation` text, else "Individual booking". `segments` are bookings that overlap the window, not rejected or
cancelled; `events` are events that overlap it, one entry per event, not cancelled or past. `recent` is the ten most
recently submitted bookings of any status. `to` must be after `from`; a window over 62 days is a 400.
From `countPendingBookings`, `sumOutstandingBalances`, `sumBookingIncomeForMonth`, `listSegmentsInRange`,
`listEventsInRange`, `listBookingsForAdmin(venueId, { tab: "all" })` (first 10).

`segments` also carry `booking_total_minor`, the whole booking's total (a booking with several segments repeats it;
count it once per `booking_reference`). `sessions` are the Rooms' regular hires: tenancy sessions that overlap the
window, cancelled ones left out, each `{ starts_at, ends_at, room, status, tenant, value_minor, billing }`. `tenant`
is the tenancy's organisation, else "Regular hire" (a person is never named). `value_minor` is the per-session rate
(frozen when the session was made), or the hourly rate times the hours; `billing` is `"session"` for those and
`"monthly"` for lines billed by the month, whose sessions carry `value_minor: null` (added 13 Dec 2026).

### How Assemble Data maps a line

| `explanation.type` | category | `external_category` |
|---|---|---|
| `tenancy_invoice`, `booking_payment`, `ticket_order`, `manual_invoice`, `stripe_orphan` | `hall-hire` | "Tenancy invoice INV-0231", "Booking BK-0412", "Ticket order TO-…", "Invoice MI-0042", "Card payment, no order" |
| `expense`, `recurring_cost_item` | by `category_key` through setting `nexus.category_map`; unmapped keys land on `other-expense` and are listed on the Connections card | "Expense · Cleaning", "Recurring · Electric" |
| `psp_fee` | `bank-charges` | "Stripe fee" |
| `transfer`, `payout` | `transfer` | |
| `church_transfer` | `transfer` | "To the church" (the church side sees it as `hall-hire` income) |
| `null` | uncoded, `coded_by = nexus:awaiting`, never on the Code page | "Awaiting Nexus" |

Every mapped line has `coded_by = nexus:<type>`, `external_id`, `external_ref = explanation.ref`.

