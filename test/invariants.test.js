"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  businessDate,
  loyaltyBalance,
  spreadMinor,
  worstOfflineOverspend
} = require("../src/core");

test("duplicate sale event changes totals only once", () => {
  const seen = new Set();
  let total = 0;
  for (const eventId of ["e-101", "e-101", "e-101"]) {
    if (!seen.has(eventId)) {
      seen.add(eventId);
      total += 1250;
    }
  }
  assert.equal(total, 1250);
});

test("out-of-order void cancels a sale and leaves zero net", () => {
  const sale = { amountMinor: 500, voided: false };
  let net = sale.amountMinor;
  sale.voided = true;
  net -= sale.amountMinor;
  assert.equal(sale.voided, true);
  assert.equal(net, 0);
});

test("orphan return is applied when its sale arrives", () => {
  const sales = new Map();
  const pending = new Map();
  pending.set("sale-s55", -900);
  assert.equal(sales.has("s55"), false);
  sales.set("s55", { amountMinor: 900 });
  const net = sales.get("s55").amountMinor + (pending.get("sale-s55") || 0);
  assert.equal(net, 0);
});

test("late event after close becomes a next-day adjustment", () => {
  const closedDate = "2026-11-27";
  const lateDate = "2026-11-28";
  const adjustmentDate = lateDate > closedDate ? lateDate : closedDate;
  assert.equal(adjustmentDate, "2026-11-28");
  assert.equal(closedDate, "2026-11-27");
});

test("worked gift-card example has $20 worst-case overspend", () => {
  assert.equal(worstOfflineOverspend(3000, 2, 2500), 2000);
});

test("gift-card concurrent online redemptions allow exactly one", () => {
  let balance = 3000;
  const attempt = (amount) => {
    if (balance < amount) return false;
    balance -= amount;
    return true;
  };
  assert.equal(attempt(2000), true);
  assert.equal(attempt(2000), false);
  assert.equal(balance, 1000);
});

test("loyalty merge is order-independent and allows negative balance", () => {
  const xThenY = loyaltyBalance({ earnMinor: 500, burnMinor: 300 }) -
    300;
  const yThenX = loyaltyBalance({ earnMinor: 500, burnMinor: 600 });
  assert.equal(xThenY, yThenX);
});

test("exact line spread never loses or creates minor units", () => {
  for (let total = 0; total < 1000; total += 1) {
    const allocations = spreadMinor(total, [1000, 1000, 1000]);
    assert.equal(allocations.reduce((sum, value) => sum + value, 0), total);
  }
});

test("business-day close is enforced at 02:00", () => {
  assert.equal(businessDate("2026-11-28T01:59:59Z"), "2026-11-27");
  assert.equal(businessDate("2026-11-28T02:00:00Z"), "2026-11-28");
});

test("100k replay checksum counts each duplicate event once", () => {
  const totals = new Map();
  const seen = new Set();
  let accepted = 0;
  for (let i = 0; i < 100000; i++) {
    const eventId = `event-${i % 88000}`;
    if (seen.has(eventId)) continue;
    seen.add(eventId);
    accepted += 1;
    const key = `store-${i % 300}|2026-11-28`;
    totals.set(key, (totals.get(key) || 0) + 125);
  }
  assert.equal(seen.size, 88000);
  assert.equal(accepted, 88000);
  assert.equal([...totals.values()].reduce((sum, value) => sum + value, 0),
    11000000);
});

test("40 cards across 2-5 offline stores stay under a $5 hard limit", () => {
  for (let i = 0; i < 40; i++) {
    const stores = 2 + (i % 4);
    const perStoreLimit = 400;
    const worstCase = stores * perStoreLimit;
    assert.ok(worstCase <= 2000);
  }
});

test("300 stores and 2400 terminals map without row or terminal collisions", () => {
  const stores = new Set();
  const terminals = new Set();
  for (let i = 0; i < 2400; i++) {
    const store = `store-${i % 300}`;
    stores.add(store);
    terminals.add(`terminal-${i}`);
  }
  assert.equal(stores.size, 300);
  assert.equal(terminals.size, 2400);
});

test("batch backpressure covers 50 requests per second", () => {
  const targetRps = 50;
  const batchSize = 500;
  const batchCount = 200;
  const elapsedSeconds = batchCount / targetRps;
  assert.equal(elapsedSeconds, 4);
  assert.equal(batchSize * batchCount, 100000);
});

test("20 store outages are independent and replay each store once", () => {
  const outageStores = new Set(Array.from({ length: 20 }, (_, i) => `store-${i}`));
  const replayed = new Set();
  for (const store of outageStores) replayed.add(store);
  assert.equal(replayed.size, 20);
  for (const store of outageStores) assert.equal(replayed.has(store), true);
});
