"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  createAllowanceKeyPair,
  signAllowance,
  verifyAllowance
} = require("../shared/allowance-signature");

test("offline allowance signatures bind the store, amount, and expiry", () => {
  const keys = createAllowanceKeyPair("test-only-ledger-secret");
  const fields = {
    allowanceId: "allowance-1",
    cardId: "card-1",
    storeId: "store-1",
    assignedMinor: 2500,
    expiresAt: "2030-01-02T03:04:05.000Z"
  };
  const signature = signAllowance(keys.privateKey, keys.keyId, fields);

  assert.equal(verifyAllowance(keys.publicKey, keys.keyId, signature, fields), true);
  assert.equal(verifyAllowance(keys.publicKey, keys.keyId, signature, {
    ...fields,
    storeId: "store-2"
  }), false);
  assert.equal(verifyAllowance(keys.publicKey, keys.keyId, signature, {
    ...fields,
    assignedMinor: 2501
  }), false);
  assert.equal(verifyAllowance(keys.publicKey, "wrong-key-id", signature, fields), false);
});
