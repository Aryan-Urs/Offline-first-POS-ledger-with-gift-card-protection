"use strict";

const assert = require("node:assert/strict");

const base = process.env.API_URL || "http://localhost:3000";
const eventCount = Number(process.env.EVENT_COUNT || 100000);
const batchSize = Number(process.env.BATCH_SIZE || 500);
const targetReadRps = Number(process.env.TARGET_RPS || 50);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function shuffle(items, seed) {
  const shuffled = [...items];
  let state = seed >>> 0;
  for (let i = shuffled.length - 1; i > 0; i--) {
    state = (1664525 * state + 1013904223) >>> 0;
    const target = state % (i + 1);
    [shuffled[i], shuffled[target]] = [shuffled[target], shuffled[i]];
  }
  return shuffled;
}

function makeEvents(runId) {
  const uniqueCount = Math.floor(eventCount * 0.88);
  const duplicateCount = eventCount - uniqueCount;
  const returnCount = Math.floor(eventCount * 0.03);
  const sales = new Array(uniqueCount);
  const returns = [];
  const returnIndices = new Set();

  function eventBusinessDate(occurredAt) {
    const date = new Date(occurredAt);
    if (date.getUTCHours() < 2) date.setUTCDate(date.getUTCDate() - 1);
    return date.toISOString().slice(0, 10);
  }

  for (let i = 0; i < uniqueCount; i++) {
    const storeId = `${runId}-store-${i % 300}`;
    const occurredAt = new Date(
      Date.UTC(2026, 10, 28, 2) + (i % (48 * 60)) * 60 * 1000
    ).toISOString();
    const amountMinor = 100 + (i % 500);
    sales[i] = {
      eventId: `${runId}-event-${i}`,
      terminalId: `${runId}-terminal-${i % 2400}`,
      storeId,
      type: "sale",
      occurredAt,
      terminalSequence: i,
      payload: {
        saleId: `${runId}-sale-${i}`,
        amountMinor,
        businessDate: eventBusinessDate(occurredAt)
      }
    };

  }
  for (let i = 0; i < returnCount && i + returnCount < uniqueCount; i++) {
    returnIndices.add(i);
    const target = sales[i + returnCount];
    const returnTime = new Date(Date.parse(target.occurredAt) - 1000).toISOString();
    returns.push({
      eventId: `${runId}-return-${i}`,
      terminalId: `${runId}-terminal-${i % 2400}`,
      storeId: target.storeId,
      type: "return",
      occurredAt: returnTime,
      terminalSequence: uniqueCount + returns.length,
      payload: {
        saleId: target.payload.saleId,
        amountMinor: 50,
        businessDate: eventBusinessDate(returnTime)
      }
    });
  }

  const uniqueEvents = returns.concat(shuffle(
    sales.filter((_event, index) => !returnIndices.has(index)),
    20261128
  ));
  assert.equal(uniqueEvents.length, uniqueCount);
  const duplicates = uniqueEvents.slice(0, duplicateCount);
  return {
    events: uniqueEvents.concat(duplicates),
    orphanReturns: returns.length,
    expectedTotals: (() => {
      const totals = new Map();
      for (const event of uniqueEvents) {
        const key = `${event.storeId}|${event.payload.businessDate}`;
        const amount = event.type === "sale"
          ? event.payload.amountMinor
          : -event.payload.amountMinor;
        totals.set(key, (totals.get(key) || 0) + amount);
      }
      return totals;
    })(),
  };
}

async function postBatch(events) {
  const started = performance.now();
  const response = await fetch(`${base}/events/batch`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ events })
  });
  const body = await response.json();
  return { status: response.status, body, ms: performance.now() - started };
}

async function main() {
  assert.ok(Number.isInteger(eventCount) && eventCount >= 100,
    "EVENT_COUNT must be an integer of at least 100");
  assert.ok(Number.isInteger(batchSize) && batchSize > 0 && batchSize <= 1000,
    "BATCH_SIZE must be between 1 and 1000");
  assert.ok(Number.isFinite(targetReadRps) && targetReadRps > 0,
    "TARGET_RPS must be greater than zero");

  const runId = `scale-${Date.now()}`;
  const { events, orphanReturns, expectedTotals } = makeEvents(runId);
  assert.equal(orphanReturns, Math.floor(eventCount * 0.03),
    "the generated workload must contain exactly 3% out-of-order returns");
  const eventTimeRange = events.slice(0, Math.floor(eventCount * 0.88))
    .reduce((range, event) => {
      const time = Date.parse(event.occurredAt);
      return {
        first: Math.min(range.first, time),
        last: Math.max(range.last, time)
      };
    }, { first: Infinity, last: -Infinity });
  assert.ok(eventTimeRange.last - eventTimeRange.first < 48 * 60 * 60 * 1000,
    "all generated event times must fit within 48 hours");
  const requestBatches = [];
  for (let start = 0; start < events.length; start += batchSize) {
    requestBatches.push(events.slice(start, start + batchSize));
  }

  const readTimings = [];
  let readFailures = 0;
  const activeReads = new Set();
  let reading = true;
  const started = performance.now();
  const readInterval = 1000 / targetReadRps;
  const reader = (async () => {
    let nextReadAt = performance.now();
    while (reading) {
      const delay = nextReadAt - performance.now();
      if (delay > 0) await sleep(delay);
      if (!reading) break;
      nextReadAt += readInterval;
      const request = (async () => {
        const readStarted = performance.now();
        try {
          const response = await fetch(`${base}/totals`);
          if (!response.ok || !Array.isArray(await response.json())) {
            readFailures += 1;
          }
        } catch {
          readFailures += 1;
        } finally {
          readTimings.push(performance.now() - readStarted);
        }
      })();
      activeReads.add(request);
      request.finally(() => activeReads.delete(request));
    }
  })();

  let accepted = 0;
  let duplicates = 0;
  let failedBatches = 0;
  const uploadTimings = [];
  for (const batch of requestBatches) {
    try {
      const result = await postBatch(batch);
      uploadTimings.push(result.ms);
      if (result.status !== 202 ||
          result.body.accepted + result.body.duplicates !== batch.length) {
        failedBatches += 1;
        continue;
      }
      accepted += result.body.accepted;
      duplicates += result.body.duplicates;
    } catch {
      failedBatches += 1;
    }
  }

  reading = false;
  await reader;
  await Promise.all(activeReads);
  const elapsedSeconds = (performance.now() - started) / 1000;

  async function verifyTotals(phase) {
    const response = await fetch(`${base}/totals`);
    assert.equal(response.status, 200, `${phase}: totals read must succeed`);
    const rows = await response.json();
    const runTotals = new Map(rows
      .filter((row) => row.store_id.startsWith(`${runId}-store-`))
      .map((row) => [
        `${row.store_id}|${String(row.business_date).slice(0, 10)}`,
        Number(row.total_minor)
      ]));
    for (const [key, expected] of expectedTotals) {
      assert.equal(runTotals.get(key), expected, `${phase}: total mismatch for ${key}`);
    }
    assert.equal(runTotals.size, expectedTotals.size,
      `${phase}: unexpected store-day rows appeared in the test run`);
  }

  await verifyTotals("incremental projection");
  const rebuild = await fetch(`${base}/read-model/rebuild`, { method: "POST" });
  assert.equal(rebuild.status, 200, "read model rebuild must succeed");
  const rebuildBody = await rebuild.json();
  await verifyTotals("rebuilt projection");

  uploadTimings.sort((a, b) => a - b);
  readTimings.sort((a, b) => a - b);
  const percentile = (values, fraction) =>
    values[Math.min(Math.floor(values.length * fraction), values.length - 1)] || 0;
  const successfulReadRps = readTimings.length / elapsedSeconds;
  const report = {
    eventCount,
    batchSize,
    uniqueEvents: accepted,
    duplicateEvents: duplicates,
    expectedUniqueEvents: Math.floor(eventCount * 0.88),
    expectedDuplicateEvents: eventCount - Math.floor(eventCount * 0.88),
    outOfOrderReturns: orphanReturns,
    failedBatches,
    failedReads: readFailures,
    targetReadRps,
    achievedReadRps: Number(successfulReadRps.toFixed(2)),
    elapsedSeconds: Number(elapsedSeconds.toFixed(2)),
    uploadP95Ms: Number(percentile(uploadTimings, 0.95).toFixed(2)),
    readP95Ms: Number(percentile(readTimings, 0.95).toFixed(2)),
    rebuildSha256: rebuildBody.sha256,
    verifiedStoreDayRows: expectedTotals.size
  };
  console.log(JSON.stringify(report, null, 2));

  assert.equal(accepted, Math.floor(eventCount * 0.88),
    "every distinct event must be accepted once");
  assert.equal(duplicates, eventCount - Math.floor(eventCount * 0.88),
    "every repeated event must be identified as a duplicate");
  assert.equal(failedBatches, 0, "no event batch may be partially accepted");
  assert.equal(readFailures, 0, "concurrent totals reads must not fail");
  assert.ok(successfulReadRps >= targetReadRps * 0.95,
    `read throughput was below ${targetReadRps * 0.95} requests/second`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
