"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createCardStateHash,
  businessDate,
  loyaltyBalance,
  spreadMinor,
  worstOfflineOverspend
} = require("../src/core");

test("old card balance hash does not match after another update", () => {
  const first = createCardStateHash("secret", "card-1", 10, 1);
  const next = createCardStateHash("secret", "card-1", 2, 2);
  assert.notEqual(first, next);
});

test("business day closes after 02:00", () => {
  assert.equal(businessDate("2026-11-28T01:59:00Z"), "2026-11-27");
  assert.equal(businessDate("2026-11-28T02:00:00Z"), "2026-11-28");
});

test("loyalty merge converges and can be negative", () => {
  assert.equal(loyaltyBalance({ earnMinor: 500, burnMinor: 300 }), 200);
  assert.equal(loyaltyBalance({ earnMinor: 500, burnMinor: 900 }), -400);
});

test("minor-unit allocations sum exactly", () => {
  const allocations = spreadMinor(1000, [1, 1, 1]);
  assert.deepEqual(allocations, [334, 333, 333]);
  assert.equal(allocations.reduce((a, b) => a + b, 0), 1000);
});

test("offline overspend formula is bounded", () => {
  assert.equal(worstOfflineOverspend(30, 2, 25), 20);
});
