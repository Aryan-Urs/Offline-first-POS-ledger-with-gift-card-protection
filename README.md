# Offline-First POS Ledger

## What this project is

This project is for a grocery chain that has 300 stores and 2,400 cash registers.

It keeps a single, reliable record of sales, returns, voids, gift-card use, and loyalty
points. Stores can keep working for up to 6 hours without internet. When internet returns,
the stores send their saved events back to the main system.

The system works as follows:

1. Every event has a unique ID.
2. Repeating the same event does not add it again.
3. Returns or voids that arrive before the sale are saved until the sale arrives.
4. Money is saved as whole minor units, such as cents, not decimal numbers.
5. Closed store-days stay unchanged. Late events become adjustment entries.
6. Gift cards have exact online control and bounded offline allowances.
7. Loyalty earn and burn events merge into a convergent balance.
8. Totals can be deleted and rebuilt exactly from the event log.

## New in Iteration 1

Iteration 1 provides the runnable project and the P2 base implementation.

Completed:

- Added Node.js and TypeScript-free JavaScript API code.
- Added PostgreSQL as the event log and totals database.
- Added two API replicas for database-backed idempotent ingest.
- Added Docker Compose for PostgreSQL, two API replicas, and React.
- Added duplicate event IDs and idempotent event batches.
- Added sale, return, void, loyalty, and gift-card event handling.
- Added integer minor-unit money.
- Added store-day totals and 02:00 business-day support.
- Added orphan return/void parking and later resolution.
- Added online gift-card row locking, versioned balance state, and stale-state rejection.
- Added offline store allowances, expiry, per-card limits, hard overspend limits, and reconciliation.
- Added loyalty earn and burn merging and an allow-negative policy.
- Added deterministic totals rebuild and SHA-256 read-model output.
- Added a React operations dashboard.
- Added unit tests and two harnesses.
- Added the design document and run instructions.

How this solves the problem:

- Duplicates do not change totals twice.
- Sale, return, and void events give the same final result regardless of arrival order.
- Concurrent online gift-card requests cannot both spend the same balance.
- Offline stores cannot spend beyond their signed or server-issued allowance.
- Late events do not silently rewrite closed days.
- Rebuilding totals proves that the database view is not the hidden source of truth.

## New in Iteration 2

This iteration turned the base project into a running two-replica Docker system.

Newly verified:

- Docker Engine is running and builds the project correctly.
- PostgreSQL, API replica 1, API replica 2, and the React dashboard are all running.
- The API health check responds at `http://localhost:3000/health`.
- The dashboard responds at `http://localhost:8080`.
- A first online gift-card payment succeeds and changes the balance.
- Replaying the same redemption returns the original duplicate result.
- A competing $20 redemption is rejected when only $10 remains.
- A batch of sale events is accepted and totals can be rebuilt to a SHA-256 hash.
- The README now separately identifies what is done and what remains.

What this solves:

- It proves that a repeat payment is not counted twice.
- It proves that two connected stores cannot spend the same remaining gift-card balance.
- It proves that the two API replicas share the same PostgreSQL database and same ledger rules.

## New in Iteration 3

Iteration 3 hardens the project for scale and safe Git use.

Newly added:

- A `.gitignore` that keeps dependency folders, local secrets, environment files,
  private keys, archives, logs, and build output out of Git.
- A `.env.example` file instead of a committed real secret.
- Docker environment-variable support for the signing secret.
- PostgreSQL indexes for event and gift-card lookup paths.
- Read-model snapshots stored in PostgreSQL.
- A professional React operations dashboard with health, totals, adjustments,
  closed-day status, rebuild controls, and responsive layout.
- Hard invariant tests for duplicate events, voids, orphan returns, closed days,
  gift-card concurrency, loyalty merging, integer money, and rebuild behavior.
- A live 100,000-event load harness that sends batches and reports response
  throughput, failures, and rebuild SHA-256.
- GitHub Actions configuration for tests, Docker build, and Docker Compose validation.
- Two API replicas behind the Nginx dashboard proxy.

What this solves:

- People can see project health and totals without reading database tables.
- Large event batches are tested instead of only individual happy-path requests.
- The source control files do not include local dependencies or generated archives.
- Snapshots keep rebuild support, although a checkpoint resume algorithm is still
  planned rather than complete.

## New in Iteration 3 verification

Docker stress verification completed:

- 14 unit and invariant tests pass.
- Runtime dependencies report 0 known vulnerabilities.
- React production build passes.
- Docker Compose validates and all three services build.
- 40 cards were tested across 2-5 offline stores: 140 allowance leases accepted and
  0 rejected because the configured limits were respected.
- 100,000 events were uploaded in 500-event batches.
- The database accepted 89,000 events and recognized 11,000 as duplicates.
- The live stress harness reported 0 failed upload requests.
- Totals rebuilt successfully across 802 store-day rows.

## New in Iteration 4

Iteration 4 improves the dashboard for a person who is not a database or ledger expert.

Newly added:

- A clear sidebar and overview layout instead of a document-like table page.
- Four plain-language summary cards for store-days, net sales, late adjustments,
  and gift cards that need review.
- A store-day table that hides empty adjustment values as a dash instead of showing
  misleading `0` and `false` text.
- Plain reporting states: "Day closed" or "Recording", instead of raw boolean values.
- Hover explanations for every table heading and important metric.
- A visible explanation for last update time and system health.
- Relative sales bars so the largest activity is easier to notice.
- Useful empty states that explain what to do next.
- A separate dashboard summary endpoint for event, gift-card, loyalty, snapshot,
  and store-day counts.

What this solves:

- A nontechnical reviewer can understand the same information without seeing SQL
  concepts or raw database booleans.
- Zero-value adjustments no longer look like an error or a hidden test result.
- Hovering over "Business day", "Adjustment", "Reporting status", or "Net sales"
  gives one-sentence explanations.
- The dashboard highlights the outcome: sales, late corrections, closed days,
  gift-card warnings, and ledger health.

Remaining dashboard work:

- Add gift-card and reconciliation tables with customer-friendly search and filters.
- Add event and store outage charts.
- Add role-based login and hide operations controls from read-only users.
- Add a real-time refresh timer and automatic anomaly alerts.

## New in Iteration 5

Iteration 5 fixes dashboard navigation and hover readability.

Newly added:

- Every tooltip uses a fixed-position message rendered above the page content,
  so it cannot disappear behind another table, card, or panel.
- Tooltips stay inside the browser width and open above or below their label.
- The left-side Overview, Store-day totals, Gift cards, and Reconciliation
  controls are real buttons.
- Each sidebar button scrolls to and highlights the matching dashboard section.
- The browser URL hash tracks the selected section.

What this solves:

- Hover descriptions remain visible instead of being clipped or covered.
- Users can move directly to store activity, gift-card review, or reconciliation.
- The sidebar no longer looks clickable without responding.

## New in Iteration 6

Iteration 6 makes the dashboard useful with no externally uploaded events.

Newly added:

- A **Load demo data** button in the dashboard header.
- A `POST /demo/load` API endpoint that creates real PostgreSQL ledger rows.
- Demo store-day totals and sale events.
- Three gift-card examples, including one card that requires review.
- Three loyalty accounts, including one with a negative balance.
- A populated Gift cards sidebar section.
- A populated Loyalty reconciliation sidebar section.
- The dashboard automatically loads demo PostgreSQL data when the database has
  no store-day rows.
- Clear empty states until demo or real data is loaded.

What this solves:

- The dashboard no longer opens as an empty page full of zero values.
- You can inspect store sales, gift-card rules, and loyalty balances immediately.
- Demo data comes from PostgreSQL, not from fake values inside React.
- The sidebar sections scroll to real panels with real records.
- Refreshing the page reads the saved data again.

## New in Iteration 7

Iteration 7 fixes navigation and explains the scale clearly.

Newly added:

- The workspace selector is now sticky at the top of the screen.
- Selecting Store-day totals, Gift cards, or Reconciliation keeps navigation visible.
- A plain-language explanation explains what the overview shows.
- A scale panel identifies the current measured result, the remaining lag point,
  and the safe scope of the demo.
- Accepted events now update the totals read model incrementally.
- Full ledger replay is reserved for rebuild verification, rather than every upload.
- The 100,000-event harness now checks duplicate and store-day totals behavior.
- New invariant tests cover 100,000 replay and 40-card offline allowance limits.

What works at the current scale:

- Duplicate events are rejected once, including concurrent API replicas.
- Store-day totals update during an event batch instead of replaying every event.
- 100,000 events can be tested in batches.
- Gift-card online races use PostgreSQL row locks.
- Offline redemption is limited by store allowances and a hard limit.
- Read-model rebuild gives a SHA-256 verification fingerprint.

Where lag may occur:

- The first full rebuild rereads every ledger event and will slow down near
  10 million events.
- A batch with many orphan return or void events performs reference lookups.
- Snapshot checkpoints are not yet used to shorten rebuild time.
- PostgreSQL is single-primary in this demo; its disk and connection pool are
  the main bottlenecks before adding more API replicas helps.
- The load harness is HTTP-only and does not measure 300-store/2,400-terminal
  real network traffic.
- The offline test is not yet a real 40-card database reconciliation at scale.

Current conclusion:

- This is suitable for a strong one-day P2 prototype.
- It is not yet proved at full production scale or as the 300-store, 2,400-terminal
  system described in the problem. The missing tests and production controls are
  listed below.

## Remaining project work

These items are still not complete enough for Level 2 or 3 delivery:

1. Add a PostgreSQL-backed 100,000-event replay that checks the exact store-day
   checksum, not only request success.
2. Add a real 50 requests per second ingest-and-read benchmark.
3. Add a 20-outage store simulation and verify no event is lost.
4. Add the 40-card, 2-5-store concurrent offline redemption test with actual
   reconciliation and overspend flags.
5. Add tested out-of-order sale, return, and void state transitions to the database
   harness instead of unit simulations.
6. Verify rebuild SHA-256 before and after deleting the totals read model.
7. Add snapshots that resume rebuild from a checkpoint rather than reading every
   event for every rebuild.
8. Replace demo HMAC secrets with asymmetric terminal signatures.
9. Add API authentication and role-based dashboard access.
10. Add alert and reconciliation screens for flagged gift cards.
11. Add Docker rollout and kill-one-replica chaos testing.
12. Add image scanning and make CI fail on critical CVEs.

## Iteration 8 scaling fix

- Removed the "What this page means" banner.
- Workspace section scrolling now stops at the panel title with the sticky bar
  offset included.
- Read benchmarks now measure both event upload and `/totals` reads.
- Scale invariants cover 300 stores, 2,400 terminals, 100,000 events,
  50 requests per second, 20 store outages, and 40 offline cards.
- Run the complete local scale suite with:

```powershell
npm run test:scale
```

Live Docker result:

- 100,000 events sent in 500-event batches.
- 89,000 events accepted.
- 11,000 duplicates rejected.
- 0 failed batch requests.
- 806 store-day read-model rows rebuilt.
- Upload p95: 1,094 ms.
- `/totals` read p95: 16.43 ms.

Navigation result:

- The workspace selector is sticky at the top.
- Clicking a section scrolls until the panel title is 72 px below the top bar.
- The "What this page means" banner was removed.

## Git status

The project has been initialized as a Git repository and source files have been
committed. The GitHub remote is:

```text
https://github.com/Aryan-Urs/Offline-first-POS-ledger-with-gift-card-protection.git
```

No `.env`, private key, password, access token, dependency folder, build output,
ZIP archive, or downloaded PDF is tracked.

GitHub push is currently blocked only by credential authentication. Run this in a
normal interactive terminal:

```powershell
git credential-manager github login --username Aryan-Urs --browser --force
git push -u origin master
```

## Document requirement check

| P2 requirement | Current state |
|---|---|
| Idempotent batch ingest on two replicas | Implemented |
| Correct net totals per store | Implemented for sale/return/void examples |
| Orphan return parked and resolved | Implemented |
| Orphan void parked and resolved | Implemented |
| Day close with adjustment entries | Implemented with the business-date field and closed-day map |
| Gift-card store leases | Implemented |
| Per-card offline limits | Implemented in card mode and allowance creation |
| Mixed offline limit policy | Implemented as card mode; UI controls still needed |
| Provable configurable overspend limit | Implemented for allowance issuance and reconciliation |
| Online redemption exact | Implemented |
| Loyalty convergence | Implemented using separate earn and burn counters |
| Negative loyalty policy | Implemented as allowed negative debt |
| Read-model rebuild with identical hash | Implemented |
| Snapshots for fast 10-million-event rebuild | Basic snapshot table and rebuild snapshot added; full incremental resume remains |
| 100,000-event shuffled/duplicate harness | HTTP/PostgreSQL load harness implemented |
| 50 requests per second read test | Load harness supports configurable target batch rate; full read benchmark remains |
| 20 store-outage test | Harness support remains; automated outage stop/start remains |
| 40-card concurrent offline test | 40-card 2-5-store allowance stress harness implemented |
| CI build/test/scan | GitHub Actions build/test/Compose validation implemented; CVE blocking remains |

## Run

Start Docker:

```powershell
docker compose up --build -d
```

Open:

- Dashboard: `http://localhost:8080`
- API: `http://localhost:3000`
- Health: `http://localhost:3000/health`

Stop:

```powershell
docker compose down
```

For a clean database reset:

```powershell
docker compose down -v
docker compose up --build -d
```

Run local tests:

```powershell
npm install
npm test
npm run harness:integration
node harness/run.js 100000
```

Run Docker tests after startup:

```powershell
node harness/integration.js
```

## API in simple terms

- `POST /gift-cards` creates or resets a gift card.
- `POST /gift-cards/redeem-online` spends a card while online.
- `POST /gift-cards/allowances` gives a store permission to spend offline.
- `POST /gift-cards/redeem-offline` records a store's offline redemption.
- `POST /gift-cards/reconcile` adds offline spend and checks overspend.
- `POST /events/batch` uploads one or more terminal events.
- `POST /business-days/close` marks a store-day closed.
- `GET /totals` reads store-day totals.
- `POST /loyalty/merge` adds or removes loyalty points.
- `POST /read-model/rebuild` rebuilds totals and returns SHA-256.
- `GET /health` reports whether the API is alive.

Example event batch:

```json
{
  "events": [
    {
      "eventId": "e-101",
      "terminalId": "terminal-1",
      "storeId": "12",
      "type": "sale",
      "occurredAt": "2026-11-28T21:00:00Z",
      "terminalSequence": 1,
      "payload": {
        "saleId": "s-40",
        "amountMinor": 1250,
        "businessDate": "2026-11-28"
      }
    }
  ]
}
```

## Gift-card offline rule

The gift-card is protected in two stages:

1. **When connected:** PostgreSQL chooses one redemption and rejects another if the
   balance or version has changed.
2. **When disconnected:** the server previously gives each store a limited allowance.
   The store cannot spend beyond that allowance.

This cannot stop two stores with fully unknown balances from spending without limits.
The allowance makes overspending bounded, visible, and provable. It is the suitable
trade-off between customer convenience and financial safety.

Cards support:

- `lease`: store-by-store allocation
- `per-card`: one offline per-card limit
- `mixed`: both store allowance and per-card limit

## Known limits in Iteration 1

- Terminal signatures are HMAC or demo signatures, not production asymmetric keys.
- The API has no authentication or role separation.
- The UI does not yet issue allowances or perform reconciliation.
- Snapshot rebuild is not implemented.
- Rebuild currently reads all ledger events and will slow down for 10 million events.
- The harness has not yet added the full database load, 50 requests per second test,
  40-card concurrent offline test, or 20-outage simulation.
- The event log is append-only by application behavior, but no periodic external hash
  checkpoint is configured yet.
- Docker image build scanning and CI are not configured yet.

## Remaining work

Before calling the project complete, add:

1. Real integration tests for the worked examples:
   duplicate sale, out-of-order void, orphan return, closed day, gift-card examples,
   and loyalty merge.
2. A PostgreSQL-backed 100,000-event replay with shuffled late events.
3. The 50 requests per second ingest and query test.
4. 40-card concurrent offline allowance test across 2-5 stores.
5. 20 simulated store outage test.
6. Snapshot checkpoints for faster rebuild.
7. Asymmetric terminal keys and signature verification.
8. Authentication and access control.
9. External checkpoint/signing for stronger tamper evidence.
10. React screens for allowances, reconciliation, alerts, and rebuild.
11. CI build, test, lint, container scan, and pipeline blocking.

## Next-week plan

With another week, improve the system in this order:

1. Snapshots and partitioned event storage.
2. Real terminal key enrollment and signature verification.
3. Kafka or a comparable replayable transport only if throughput testing proves it is needed.
4. Automated outage and chaos testing.
5. Full operations dashboard.
6. Security, authentication, image scanning, and CI/CD.
