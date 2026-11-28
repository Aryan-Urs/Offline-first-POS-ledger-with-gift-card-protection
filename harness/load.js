"use strict";

const base = process.env.API_URL || "http://localhost:3000";
const eventCount = Number(process.env.EVENT_COUNT || 100000);
const batchSize = Number(process.env.BATCH_SIZE || 500);
const targetRps = Number(process.env.TARGET_RPS || 50);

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

function makeEvent(index) {
  const duplicate = index % 100 < 12;
  const eventNumber = duplicate ? index - (index % 12) : index;
  const store = eventNumber % 300;
  const minute = eventNumber % 2880;
  const occurred = new Date(Date.UTC(2026, 10, 26, 0, minute)).toISOString();
  return {
    eventId: `load-e-${eventNumber}`,
    terminalId: `terminal-${eventNumber % 2400}`,
    storeId: `store-${store}`,
    type: index % 20 === 0 ? "return" : "sale",
    occurredAt: occurred,
    terminalSequence: eventNumber,
    payload: index % 20 === 0
      ? { saleId: `load-s-${eventNumber - 1}`, amountMinor: 100 + eventNumber % 500 }
      : { saleId: `load-s-${eventNumber}`, amountMinor: 100 + eventNumber % 500 }
  };
}

async function main() {
  const batches = [];
  for (let start = 0; start < eventCount; start += batchSize) {
    const end = Math.min(start + batchSize, eventCount);
    batches.push(Array.from({ length: end - start }, (_, i) => makeEvent(start + i)));
  }

  let accepted = 0;
  let duplicates = 0;
  let failures = 0;
  const timings = [];
  const readTimings = [];
  const started = performance.now();
  const interval = 1000 / targetRps;

  for (let i = 0; i < batches.length; i++) {
    const batchStarted = performance.now();
    const result = await postBatch(batches[i]);
    timings.push(result.ms);
    if (result.status !== 202) failures += 1;
    accepted += result.body.accepted || 0;
    duplicates += result.body.duplicates || 0;
    const readStarted = performance.now();
    const read = await fetch(`${base}/totals`);
    readTimings.push(performance.now() - readStarted);
    if (!read.ok) failures += 1;

    const remaining = interval - (performance.now() - batchStarted);
    if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
  }

  timings.sort((a, b) => a - b);
  readTimings.sort((a, b) => a - b);
  const p95 = timings[Math.floor(timings.length * 0.95)] || 0;
  const readP95 = readTimings[Math.floor(readTimings.length * 0.95)] || 0;
  const elapsedSeconds = (performance.now() - started) / 1000;

  const rebuild = await fetch(`${base}/read-model/rebuild`, { method: "POST" });
  const rebuildBody = await rebuild.json();

  console.log(JSON.stringify({
    eventCount,
    batchSize,
    targetRps,
    elapsedSeconds: Number(elapsedSeconds.toFixed(2)),
    requests: batches.length,
    accepted,
    duplicates,
    failures,
    p95RequestMs: Number(p95.toFixed(2)),
    p95ReadMs: Number(readP95.toFixed(2)),
    rebuildSha256: rebuildBody.sha256,
    storeDayRows: rebuildBody.rows
  }, null, 2));

  if (failures > 0) process.exitCode = 1;
}

main();
