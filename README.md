# P2 — Offline-first POS ledger with gift-card protection

This submission is a working prototype for a grocery chain with 300 stores and
2,400 terminals. It records POS events, builds daily totals, and bounds gift
card spending when a store loses its central connection.

## Run it

Requirements: Docker Desktop with the engine running; Node.js 22+ and npm for
tests.

```powershell
docker compose up --build -d
```

Open the dashboard at <http://localhost:8080>, the demo store register at
<http://localhost:3101>, and API health at <http://localhost:3000/health>.
Compose starts PostgreSQL, two API replicas, the store gateway, and the web
dashboard. Stop the stack with `docker compose down`; the named database and
gateway volumes are retained.

The Compose signing secret and database credentials are for local development
only. Never put real credentials in Git. For non-demo use, set a private,
high-entropy `LEDGER_SIGNING_SECRET` in an ignored `.env` file. Changing the
secret invalidates active offline allowances; sync queued sales and issue new
allowances after a key change.

## How it works

```text
React dashboard ───────────────┐
                               v
POS terminal -> Store gateway -> Node API replicas -> PostgreSQL
                   |                  |
              SQLite outbox      event log + totals
```

Each event has a stable ID. PostgreSQL commits the event and its read-model
effects in one transaction. Replays with identical content are no-ops; reusing
an ID with different content is rejected. Returns and voids that arrive before
their sale are parked and applied when the sale arrives. A late event does not
rewrite a closed day; it becomes an adjustment on the next open day.

Connected gift-card redemption locks the card row, so simultaneous requests
cannot spend the same balance. Before an outage, central service reserves
store-bound spending allowances against the card's balance and configured hard
overspend limit. The central API signs allowance details with Ed25519. The
gateway caches the public verification key and verifies the card, store,
amount, expiry, and key ID locally. A SQLite transaction consumes allowance
capacity and saves each redemption in a durable outbox. Stable IDs make sync
retries safe.

Disconnected stores cannot see each other's latest spending. Allowances bound
that risk, but do not make disconnected stores globally consistent. Money is
stored as integer minor units. Loyalty earns and burns are additive counters;
negative balances are allowed, so merge order does not change the result.
There is no public blockchain: the event log and rebuild checksum help detect
inconsistency but are not legal proof against a privileged database operator.

## Tests and evidence

```powershell
npm test
npm run lint
```

`npm test` covers event and money invariants, Ed25519 allowance verification,
concurrent local spending, signature tampering, gateway restart, outbox retry,
and duplicate handling. The integration harness exercises actual API/database
behavior; the load harness generates 100,000 events with 12% duplicates,
3% out-of-order returns, timestamps within 48 hours, and concurrent totals
reads. Both write test data: run them only against a disposable database.

```powershell
$env:API_URL = "http://localhost:8080"
npm run harness:integration
npm run harness:load
```

The latest run against a disposable local PostgreSQL database used the corrected
48-hour workload: 88,000 unique events, 12,000 duplicates, and 3,000
out-of-order returns. It verified 601 store-day rows and the same SHA-256 after
rebuild, with zero failed batches or reads at 50 reads/second. On this local
machine the run took 220.6 seconds; upload-batch p95 was 1,534.09 ms and read
p95 was 3.51 ms. The rebuild fingerprint was
`74d1ae28e98758780cf8cc21c42bcf4a530aefd89a76724dd60636faece00539`.
These are machine-specific measurements; the CI run for the final commit is
still required.

## Requirement status and limits

| Problem requirement | Current evidence / limit |
|---|---|
| Duplicate and conflicting event IDs | Implemented; API integration-tested |
| Out-of-order returns/voids and late adjustments | Implemented; API integration-tested |
| 02:00 business-day close | Implemented in UTC; store time zones/DST remain |
| Exact online gift-card spending | PostgreSQL row lock; concurrent API-tested |
| Bounded offline gift-card spending | Per-store allowances with a configurable card hard limit |
| Offline use and later sync | SQLite gateway, signature check, restart and retry test |
| Loyalty convergence and negative policy | Additive earn/burn counters; negative balances allowed |
| 100,000 events / 12% duplicates / 3% returns | Passed locally with timestamps within 48 hours; final CI run pending |
| 50 reads/second during upload | 50 reads/second achieved locally with zero failed reads |
| 40 cards across 2–5 stores | Actual API integration test and reconciliation |
| 20 store gateways during an outage | Concurrent local caps, independent queues, restart, and replay tested; six elapsed hours and power loss not tested |
| Drop/rebuild identical totals hash | Opt-in integration check; run only on a disposable DB |
| 10-million-event snapshot recovery | **Not implemented**; snapshots are not replay checkpoints |
| Production authentication and recovery | **Not implemented**; see next steps |

This is not a production-capacity guarantee. The current prototype still has
one PostgreSQL primary, no terminal/gateway authentication, no protection
against local SQLite counter rollback, no backup/failover exercise, and a
full-log rebuild. A locally accepted sale can still be rejected centrally if
the gateway database or device clock is tampered with.

## Next steps with another week

1. Authenticate terminals and gateways; enroll, rotate, and revoke keys; protect
   local allowance counters against rollback.
2. Extend the 20-gateway outage test to six elapsed hours and include power
   loss, disk exhaustion, and terminal restarts.
3. Configure store time zones and decide how events older than 48 hours are
   handled.
4. Use snapshots to resume rebuilds and test recovery at 10 million events.
5. Add backups, restore/failover drills, monitoring, rate limits, and production
   secret management.

## Submission contents

- [DESIGN.md](./DESIGN.md) — assumptions, component diagram, data model, consistency,
  failure handling, and deliberate exclusions.
- Source code plus focused automated tests.
- `docker-compose.yml` and Dockerfiles for a one-command local deployment.
- This README with run instructions, evidence, limitations, and next steps.

Before the panel, be ready to explain the offline spending trade-off: a central
service can enforce one exact balance online, but disconnected stores need
separate capped allowances because they cannot coordinate in real time.
