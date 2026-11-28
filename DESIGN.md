# P2 design: Offline-first POS ledger

## Assumptions and hard problem

The target is 300 stores and 2,400 terminals. A store can be disconnected for
up to six hours; events can be duplicated, reordered, and delayed up to 48
hours. Online gift-card spending must be exact. Offline stores cannot share a
live balance, so the design caps each store's independent permission and makes
the worst-case overspend calculable. The prototype uses UTC and a 02:00
business-day boundary until each store's time zone is configured.

## Components

```text
POS/browser -> per-store Node gateway (SQLite allowance + outbox)
                         | reconnect / retry
React dashboard -> Nginx -> Node API x2 -> PostgreSQL
                                  event log + rebuildable read models
```

PostgreSQL is the source of truth. The two API processes share one database.
The store gateway remains available during a central outage and persists its
queue in a named SQLite volume. The React dashboard explains totals and
provides a demo register. There is no message broker: PostgreSQL transactions
and the local outbox cover the current scope without another service to
operate.

## Data model

- `ledger_events`: append-only event IDs, payloads, timestamps, and hashes.
- `store_day_totals`: rebuildable sales/adjustment projection.
- `reference_states` and `pending_actions`: sale state and returns/voids that
  arrive before the sale they reference.
- `gift_cards`, `offline_allowances`, `gift_card_redemptions`: exact online
  balance, signed store-level offline reservations, and settlement/review.
- `loyalty_accounts`: additive earned and burned counters.
- Gateway SQLite: signed allowance details/public verification keys and a
  durable redemption outbox with stable event IDs.

Amounts are integer minor units. An event ID is unique; same-ID/same-content
retries are harmless, while same-ID/different-content requests are rejected.

## Consistency choices

Each event batch and its projection changes commit in one PostgreSQL
transaction. Row locks serialize online gift-card redemptions and allowance
reservations. Returns and voids apply when their sale is known; otherwise they
wait in `pending_actions`. Closed days are preserved; late activity becomes a
linked adjustment on the next open day. Rebuild uses the same event rules and
returns a SHA-256 comparison fingerprint.

Offline allowances are reserved centrally against the current card balance
plus its configured hard limit. Ed25519 signatures cover allowance ID, card,
store, maximum amount, expiry, and signing-key ID. The gateway caches the
public key and checks the signature before it accepts an offline redemption.
Both API replicas derive the same signing pair from the configured secret; the
private key never goes to the store.
SQLite uses a write transaction to decrement allowance capacity and append the
outbox event atomically. Retries reuse event IDs. Loyalty earns and burns are
separate counters, so their merged difference is independent of upload order;
negative points are allowed.

## Failures and trade-offs

- Central API unavailable: the gateway uses existing signed allowances and
  queues events locally. Without an allowance, it rejects offline spending.
- Gateway restart: WAL-backed SQLite preserves the allowance and outbox. If
  local storage is full or unavailable, the register must stop accepting
  offline redemptions rather than claim they were saved.
- Partial upload / lost response: retry the same IDs; central deduplication
  prevents a second effect.
- API process crash: PostgreSQL rolls back an incomplete transaction; another
  replica can handle the retry.
- Two disconnected stores spending the same card: there is no real-time
  coordination. Store allowances bound, but cannot eliminate, cross-store
  overspend; central reconciliation flags it.
- Local database rollback or unauthenticated gateway access: a modified
  spending counter may let a store accept sales that central later rejects.
  Public-key signatures prevent forged/changed allowances, not device tampering.

## Deliberately left out

No public blockchain, Kafka, or RabbitMQ is included. A database event log plus
unique IDs and rebuildable projections addresses the tested consistency needs;
a local checksum is not legal non-repudiation. Production terminal identity,
gateway authentication, protected local counters, key enrollment/rotation,
store time zones, six-hour multi-store chaos testing, 10-million-event
snapshot-based recovery, backup/failover, and monitoring are not complete.
