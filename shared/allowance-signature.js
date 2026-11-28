"use strict";

const crypto = require("node:crypto");

const PRIVATE_KEY_PREFIX = Buffer.from(
  "302e020100300506032b657004220420",
  "hex"
);
const DOMAIN = "aptos-pos-offline-allowance-v1";

function createAllowanceKeyPair(secret) {
  const seed = crypto.createHash("sha256")
    .update(`${DOMAIN}\0${secret}`)
    .digest();
  const privateKey = crypto.createPrivateKey({
    key: Buffer.concat([PRIVATE_KEY_PREFIX, seed]),
    format: "der",
    type: "pkcs8"
  });
  const publicKey = crypto.createPublicKey(privateKey);
  const publicKeyDer = publicKey.export({ format: "der", type: "spki" });
  return {
    privateKey,
    publicKeyDer,
    publicKey: publicKeyDer.toString("base64"),
    keyId: crypto.createHash("sha256").update(publicKeyDer).digest("hex")
  };
}

function allowanceMessage(keyId, fields) {
  return Buffer.from(JSON.stringify({
    domain: DOMAIN,
    keyId,
    allowanceId: fields.allowanceId,
    cardId: fields.cardId,
    storeId: fields.storeId,
    assignedMinor: Number(fields.assignedMinor),
    expiresAt: new Date(fields.expiresAt).toISOString()
  }));
}

function signAllowance(privateKey, keyId, fields) {
  return crypto.sign(null, allowanceMessage(keyId, fields), privateKey)
    .toString("base64url");
}

function allowanceKeyIdFromBase64(publicKey) {
  if (typeof publicKey !== "string") return null;
  const der = Buffer.from(publicKey, "base64");
  if (!der.length || der.toString("base64") !== publicKey) return null;
  return crypto.createHash("sha256").update(der).digest("hex");
}

function verifyAllowance(publicKey, keyId, signature, fields) {
  if (allowanceKeyIdFromBase64(publicKey) !== keyId ||
      typeof signature !== "string" ||
      !/^[A-Za-z0-9_-]{86}$/.test(signature)) {
    return false;
  }
  try {
    const key = crypto.createPublicKey({
      key: Buffer.from(publicKey, "base64"),
      format: "der",
      type: "spki"
    });
    return crypto.verify(
      null,
      allowanceMessage(keyId, fields),
      key,
      Buffer.from(signature, "base64url")
    );
  } catch {
    return false;
  }
}

module.exports = {
  allowanceKeyIdFromBase64,
  createAllowanceKeyPair,
  signAllowance,
  verifyAllowance
};
