"use strict";

const crypto = require("crypto");

function hmacState(secret, fields) {
  return crypto.createHmac("sha256", secret)
    .update(JSON.stringify(fields))
    .digest("hex");
}

function createCardStateHash(secret, cardId, balanceMinor, version) {
  return hmacState(secret, { cardId, balanceMinor, version });
}

function businessDate(occurredAt, closeHour = 2) {
  const date = new Date(occurredAt);
  if (Number.isNaN(date.getTime())) throw new Error("invalid event time");
  if (date.getUTCHours() < closeHour) date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

function loyaltyBalance({ earnMinor = 0, burnMinor = 0 }) {
  return earnMinor - burnMinor;
}

function spreadMinor(totalMinor, weights) {
  if (!Number.isInteger(totalMinor) || totalMinor < 0) throw new Error("invalid total");
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) throw new Error("invalid weights");
  const allocations = weights.map((weight) =>
    Math.floor((totalMinor * weight) / sum)
  );
  let remainder = totalMinor - allocations.reduce((a, b) => a + b, 0);
  for (let i = 0; remainder > 0; i = (i + 1) % allocations.length) {
    allocations[i] += 1;
    remainder -= 1;
  }
  return allocations;
}

function worstOfflineOverspend(cardBalanceMinor, activeStoreCount, perStoreLimitMinor) {
  return Math.max(0, activeStoreCount * perStoreLimitMinor - cardBalanceMinor);
}

module.exports = {
  hmacState,
  createCardStateHash,
  businessDate,
  loyaltyBalance,
  spreadMinor,
  worstOfflineOverspend
};
