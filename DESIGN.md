# P2 design

## Goal

Accept retries and out-of-order store events without counting money twice, keep
closed business-day totals stable, and control gift-card risk across connected
and disconnected stores.

## Components

- React dashboard for store-day totals and gift-card/loyalty summaries.
- A per-store Node gateway that serves the React register page and keeps offline
  allowances and a redemption outbox in SQLite.
- Node/Express API for event ingestion, gift cards, day close, and rebuilding.
- PostgreSQL as the event log, current gift-card state, and dashboard read model.
- Docker Compose with one database, two API replicas, and one demo store gateway.
- API integration and load harnesses.

## Source of truth and read models

`ledger_events` is the event history. Event IDs are unique. Each accepted batch
and its projection changes commit in one transaction. Repeating the same event
with the same details is harmless; repeating an ID with different details is
rejected.

`store_day_totals` is a rebuildable view. It is not the event history.
`reference_states` tracks sale references and `pending_actions` holds returns
and voids that arrive before their sale. A rebuild restores those tables from
the event log. Business-day close is also recorded as a ledger event so a
rebuild can restore the closed flag.

## Event ordering

Arrival order and event time are different. Ingestion applies a return or void
immediately if its sale is known; otherwise it stores the action and resolves it
when the sale arrives. Returns cannot exceed the original sale amount. A void
after partial returns reverses only the remaining sale value. Rebuild sorts by
event time, terminal sequence, then event ID and uses the same pending-reference
rule.

## Business day

The prototype assigns days using UTC with a 02:00 boundary. Closing a day and
applying an event coordinate through a PostgreSQL transaction lock. If the
event's day is closed, it becomes an adjustment on the next open day. Store
time zones and daylight-saving rules remain production work.

## Gift cards

Connected redemption locks the card row, checks the current balance/version,
and updates the balance within one transaction. Offline allowances are reserved
against the card balance plus its configured hard limit. An allowance is
store-bound, expires within six hours, and is signed with the local HMAC secret.
Issuance and use are serialized against the card/allowance rows so two requests
cannot exceed the same reservation.

Disconnected terminals send redemptions to their store's local gateway. The
gateway uses a SQLite transaction to reserve allowance capacity and append each
redemption to a durable outbox. When central service returns, it uploads events
with stable IDs; retrying a partially completed upload is idempotent.

The prototype gateway trusts the allowance record it cached while online. It
does not verify the central HMAC signature itself while offline, and its LAN API
has no authentication. If local data is altered, a redemption can be accepted
at the store and rejected by the central API during sync. Production requires
public-key allowance verification, gateway/terminal authentication, and
managed key enrollment before relying on offline approvals.

## Loyalty and money

Loyalty earns and burns are separate additive counters. Their difference
converges regardless of arrival order; this prototype allows a negative balance.
Money is stored in integer minor units to avoid floating-point rounding.

## Scale approach

The current deployment has two API processes sharing one PostgreSQL primary.
The load harness represents 300 stores and 2,400 terminals, sends exact duplicate
and out-of-order event records, checks final totals, and measures concurrent
totals reads. This is a local benchmark, not a 300-store deployment test.

The rebuild currently replays the full event log. Snapshot rows are recorded but
not used as replay checkpoints, so ten-million-event recovery has not been
demonstrated. More API replicas cannot remove PostgreSQL's single-primary write
limit.

## Trust and tamper evidence

Unique constraints, row locks, and checksums provide useful consistency checks.
They do not prove legal non-repudiation: the local HMAC secret is shared,
terminals are not authenticated, and no checkpoint is anchored outside the
database. Production needs per-terminal asymmetric keys, authorization,
independent audit retention, backup/restore, and key lifecycle controls.

## Deliberately not included

There is no public blockchain, Kafka, or RabbitMQ in this prototype. PostgreSQL
transactions provide the ordering and atomicity needed for the current workload.
A broker or distributed ledger should be added only if verified requirements
justify its operational cost.
