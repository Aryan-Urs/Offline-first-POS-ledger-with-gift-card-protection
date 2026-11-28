# P2 Design

## Hard core

The system must process at-least-once uploads as exactly-one ledger effects. It does this with unique event IDs, unique database insertions, and transactionally rebuilt read models.

## Components

- React/HTML operations UI
- Node/Express ingestion API
- PostgreSQL event log and projections
- Offline terminal buffers
- Harness and invariant checker

## Data model

`ledger_events` is the append-only source of truth. `gift_card_redemptions` records unique redemption effects. `store_day_totals` is a rebuildable read model. `offline_allowances` records store-specific offline spending permission. `loyalty_accounts` stores a mergeable earn and burn pair.

## Consistency

Online gift-card updates use a PostgreSQL row lock and a server-signed balance hash. One successful transaction changes the version and balance; a stale balance hash is rejected. Offline redemption is constrained by a store allowance or per-card limit. On reconnect, duplicate event IDs are ignored and reconciliation records the actual overspend.

## Ordering

Events keep terminal sequence and server receipt time. Totals rebuild in `(occurred_at, terminal_sequence, event_id)` order. A return or void without a sale is parked by reference and resolved when the sale arrives.

## Day close

An event is assigned to a store business day with a 02:00 close. Late events matching a closed day are posted as adjustments to the next open day. Closed day totals are not rewritten.

## Failure modes

- Duplicate upload: ignored by event ID.
- Database/API crash: the database transaction rolls back.
- Orphan return or void: retained as pending.
- Offline overspend: bounded by allowance, detected at reconciliation.
- Invalid signed card state: rejected.
- Read-model loss: rebuilt deterministically from the event log.

## Deliberately left out

The first version does not implement a public blockchain, Kafka, or RabbitMQ. It also does not implement real asymmetric terminal enrollment or a full React build. These are not needed for the event-sourcing correctness proof and would consume the one-day build budget.
