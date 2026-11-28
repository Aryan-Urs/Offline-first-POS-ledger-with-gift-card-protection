# Offline-first POS ledger

## What this project does

This is a prototype for a grocery chain with 300 stores and 2,400 registers. It
records sales, returns, voids, gift-card redemptions, and loyalty changes.

The short version: each action is saved as a uniquely identified event in
PostgreSQL. The dashboard totals are a view of those events, so the view can be
rebuilt if it is lost. Repeating an event ID does not apply the action twice.

## Iteration 9: correctness, concurrency, and dashboard usability

New in this iteration:

- The Store-day activity panel now has a **Collapse rows / Show rows** control.
  The table has its own 430-pixel scroll area, so it no longer makes the page
  extremely long and the controls remain easy to reach.
- A return or void received before its sale is parked and applied when the sale
  arrives. Returns cannot exceed a sale's amount; a void after a partial return
  reverses only the remaining sale value.
- Retrying an event ID with different contents is rejected instead of being
  silently treated as a duplicate. A failed batch is rolled back as one unit.
- Closing a business day writes a close event to the ledger. Late events skip
  any already-closed days and become adjustments on the next open day.
- Online gift-card spending uses a row lock. Offline allowance issuance is also
  serialized per card, and direct/offline-upload redemptions must present the
  matching signed, store-bound allowance.
- The database checks that offline allowance usage and issuance stay within
  the card's reserved amount. Reconciliation counts only unsettled offline use,
  and repeating reconciliation with nothing new to settle is a no-op.
- The load harness now sends 100,000 events with 12% exact duplicates and
  3% out-of-order returns, checks the final totals against an independent
  expected result, and drives concurrent `/totals` reads at a configurable
  target rate.
- The integration harness exercises actual API/database behavior for orphan
  events, closed days, atomic batches, concurrent gift-card spending, allowance
  caps, offline event uploads, and repeatable rebuilds.
- JavaScript syntax checks now work on Windows as well as CI.

In simple terms: this iteration makes the display shorter and makes the server
more careful about repeated events, late corrections, and competing gift-card
requests.

## How one transaction moves through the system

1. A register creates an event with an ID, store, terminal, time, and details.
2. The API validates the event and writes the batch inside one PostgreSQL
   transaction. If an event in the batch is invalid, none of that batch is
   committed.
3. PostgreSQL's unique event ID prevents the same event from being counted
   twice. Reusing an ID for different event details is an error.
4. The API updates the dashboard totals in the same transaction. Returns and
   voids with no matching sale wait in a pending list.
5. At day close, the day is marked closed and a close event is recorded. Later
   events go to the next open day as adjustments.
6. If dashboard totals are lost, the rebuild endpoint reads the event log and
   recreates totals and reference state.

## Important decisions in plain language

- **PostgreSQL:** one central place protects connected gift-card balances and
  stores the ledger safely. API replicas share this database.
- **No blockchain for this prototype:** the append-only event table and rebuild
  checksum demonstrate the ledger idea with less operational overhead. A local
  checksum is not proof against an administrator who can change both the data
  and checksum; real non-repudiation needs terminal identity, asymmetric
  signatures, access controls, and independently stored checkpoints.
- **No Kafka or RabbitMQ yet:** PostgreSQL transactions already provide the
  required ordering and deduplication at this prototype's scope. Add a message
  broker only after measured throughput or independent consumers require one.
- **Online gift cards:** a database lock lets only one competing request use a
  given remaining balance.
- **Offline gift cards:** independent disconnected stores cannot know one
  another's latest spending. The system can bound that risk by issuing each
  store a limited allowance. It cannot promise zero overspend while stores are
  disconnected.
- **Money:** amounts are integer minor units (for example, cents), not decimal
  floating-point values.
- **Business day:** the prototype uses UTC with a 02:00 close. Real stores need
  configurable time zones and daylight-saving-time rules.

## Requirement status

| Requirement | Status |
|---|---|
| Duplicate and conflicting event IDs | Implemented; API integration-tested |
| Sale, return, void, including orphan actions and return caps | Implemented; API integration-tested |
| Atomic event batches | Implemented; rollback integration-tested |
| 02:00 business-day close and late adjustments | Implemented in UTC; close event is rebuildable |
| Event arriving 48 hours late | API integration-tested; no maximum-age cutoff is enforced |
| Online gift-card concurrency | Database row locking; integration-tested |
| Bounded offline allowances and reconciliation | Signed/store-bound allowance and actual concurrent API tests |
| Offline terminal operation with no network | **Not complete**; current redemption endpoint still needs the API |
| Loyalty earn/burn convergence | Additive event counters; negative balances are allowed |
| 100,000-event test, 12% duplicates, 3% early returns | Previous 100,000-event run verified 12% duplicates but only 2.64% returns; exact 3% run is still needed |
| 50 reads/second during event uploads | Previous run achieved 50 reads/second with no failed reads; see measured result below |
| 40 cards across 2–5 stores | API test with 140 actual redemptions and reconciliation |
| 20 stores disconnected for 6 hours | **Not complete**; no terminal queue / outage-and-reconnect simulation |
| Delete and rebuild totals with same checksum | Opt-in integration test; requires isolated test database |
| 10-million-event rebuild using snapshots | **Not complete**; snapshots are recorded but are not used to resume replay |
| 300 stores / 2,400 terminals | Represented in the load data; not a production deployment test |
| Authentication, terminal key enrollment, production signatures | **Not complete** |
| High availability, backup/restore, production monitoring | **Not complete** |

### Latest measured 100,000-event run

The completed run accepted 88,000 unique events and recognized 12,000 exact
duplicates. It included 2,640 out-of-order returns (2.64% of submitted events),
verified 582 store-day totals before and after a rebuild, and had no failed
batches or reads. During uploads, it achieved the target of 50 reads/second;
read p95 was 10.92 ms, upload-batch p95 was 4,164 ms, and the full run took
633 seconds on this machine.

This run started before the harness was adjusted to generate exactly 3,000
returns and before the final API changes. It is an indicative baseline, not a
pass claim for the exact final 100,000-event scenario. The updated integration
tests have passed, including concurrent gift-card cases and delete-and-rebuild;
the exact updated 100,000-event benchmark remains to be rerun. The measured
multi-second batch p95 also shows that write throughput needs further
optimization before claiming production-scale performance.

Passing a local test is evidence for that scenario, not a guarantee of
production capacity. The current system has one PostgreSQL primary, no
authentication, no independent terminal signature verification, and a full-log
rebuild that will become slower as the ledger grows.

## Run the application

Requirements: Docker Desktop with the engine running, Node.js, and npm.

```powershell
docker compose up --build -d
```

Open:

- Dashboard: <http://localhost:8080>
- API health: <http://localhost:3000/health>

The local database password and signing key in Compose are development-only.
Set a private `LEDGER_SIGNING_SECRET` in a local `.env` before using the demo
outside a private machine. Never commit `.env` or production credentials.

## Tests

Run unit tests and syntax checks:

```powershell
npm test
npm run lint
```

The integration test writes test records and runs a rebuild. The load test
uploads 100,000 events by default and adds test data. Run both only against a
disposable local database, never against a database containing data you need.

```powershell
$env:API_URL = "http://localhost:3000"
npm run harness:integration
npm run harness:load
```

`npm run test:scale` runs unit tests, syntax checks, integration tests, and the
100,000-event benchmark in sequence.

For the destructive "delete totals then rebuild" check, set both variables only
when the API and direct database URL point to a throwaway test database:

```powershell
$env:API_URL = "http://localhost:3000"
$env:DATABASE_URL = "postgres://pos:pos@localhost:5432/pos"
$env:VERIFY_DROP_REBUILD = "true"
npm run harness:integration
```

Load-test settings can be changed without editing code:

```powershell
$env:EVENT_COUNT = "100000"
$env:BATCH_SIZE = "500"
$env:TARGET_RPS = "50"
npm run harness:load
```

The load run checks each accepted/duplicate count, each final store-day total,
read failures, and measured read throughput. The report's p95 values are
observations on the machine running the test, not service-level guarantees.

## Demo walkthrough for a reviewer

1. Open the dashboard and explain that each row is one store and business day.
   Hover over a table heading for its plain-language definition.
2. Collapse the Store-day activity rows, then expand them again. The row list
   scrolls inside its panel rather than consuming the whole page.
3. Explain that a repeated event ID is ignored, but an event ID reused for
   different details is rejected.
4. Explain late events: a closed day's total is preserved; a correction appears
   on the next open day.
5. Explain the gift-card tradeoff: connected stores get exact balance control;
   disconnected stores get limited spending permissions, so possible overspend
   has a configured ceiling.
6. Use **Verify totals from event log** to demonstrate rebuilding the totals.
   The SHA-256 value is a comparison fingerprint, not a legal signature.

## Remaining work before a production claim

1. Build a real local register queue and verify signed allowances at the
   terminal while disconnected; test 20 stores offline and reconnecting.
2. Use per-terminal asymmetric keys, enrollment/rotation/revocation, API
   authentication, and role-based dashboard access.
3. Make store time zones configurable and define an explicit policy for events
   older than 48 hours.
4. Use snapshots as actual replay checkpoints and test recovery at 10 million
   events, including concurrent reads and writes during rebuild.
5. Add PostgreSQL backup/restore, failover, retention/partitioning, monitoring,
   rate limits, and production secret management.
6. Test 300-store network behavior, terminal disk limits, prolonged outages,
   and operator alerts with realistic infrastructure.

## API quick reference

- `POST /events/batch` — transactionally upload sale/return/void/loyalty/gift-card
  events (maximum 1,000 per batch).
- `POST /business-days/close` — close a store's UTC business day.
- `GET /totals` and `GET /dashboard` — read the dashboard views.
- `POST /read-model/rebuild` — rebuild totals and return a checksum.
- `POST /gift-cards` — create a demo card.
- `POST /gift-cards/redeem-online` — connected redemption.
- `POST /gift-cards/allowances` — reserve a signed, store-bound offline limit.
- `POST /gift-cards/redeem-offline` — record offline use when connected again.
- `POST /gift-cards/reconcile` — settle received offline redemption events.
- `POST /loyalty/merge` — add earn/burn counters.
