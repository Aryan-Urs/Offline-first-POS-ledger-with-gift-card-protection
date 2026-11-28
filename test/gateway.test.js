"use strict";

const assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const { createGateway } = require("../gateway/server");
const {
  createAllowanceKeyPair,
  signAllowance
} = require("../shared/allowance-signature");

async function startGateway(gateway) {
  const server = gateway.app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  return {
    server,
    base: `http://127.0.0.1:${server.address().port}`
  };
}

async function closeGateway(instance) {
  if (!instance) return;
  instance.server.closeAllConnections();
  await new Promise((resolve) => instance.server.close(resolve));
  instance.gateway.close();
}

async function request(base, path, body) {
  const response = await fetch(`${base}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: response.status, body: await response.json() };
}

test("store gateway durably caps offline redemption and retries sync", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "pos-gateway-"));
  const databasePath = join(directory, "gateway.sqlite");

  let centralOnline = true;
  const acceptedEvents = new Set();
  const signingKeys = createAllowanceKeyPair("test-only-ledger-secret");
  const fetchImpl = async (url, options) => {
    if (!centralOnline) throw new Error("central API disconnected");
    const path = new URL(url).pathname;
    const body = options.body ? JSON.parse(options.body) : {};
    if (path === "/gift-cards/allowances/verification-key") {
      return new Response(JSON.stringify({
        algorithm: "Ed25519",
        keyId: signingKeys.keyId,
        publicKey: signingKeys.publicKey
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (path === "/demo/load" || path === "/read-model/rebuild") {
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }
    if (path === "/gift-cards/allowances") {
      return new Response(JSON.stringify({
        ...body,
        keyId: signingKeys.keyId,
        signature: signAllowance(signingKeys.privateKey, signingKeys.keyId, body)
      }), { status: 201, headers: { "content-type": "application/json" } });
    }
    if (path === "/gift-cards/redeem-offline") {
      if (acceptedEvents.has(body.eventId)) {
        return new Response(JSON.stringify({ status: "duplicate" }), {
          status: 200,
          headers: { "content-type": "application/json" }
        });
      }
      acceptedEvents.add(body.eventId);
      return new Response(JSON.stringify({ status: "approved" }), {
        status: 201,
        headers: { "content-type": "application/json" }
      });
    }
    throw new Error("unexpected central endpoint");
  };

  const open = () => {
    const gateway = createGateway({
      storeId: "store-17",
      centralApiUrl: "http://central.invalid",
      databasePath,
      fetchImpl
    });
    return startGateway(gateway).then((instance) => ({ ...instance, gateway }));
  };

  let instance = await open();
  t.after(async () => {
    await closeGateway(instance);
    rmSync(directory, { recursive: true, force: true });
  });

  assert.equal((await request(instance.base, "/demo/load", {})).status, 200);
  assert.equal((await request(instance.base, "/read-model/rebuild", {})).status, 200);

  const expiry = new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString();
  const allowance = await request(instance.base, "/allowances", {
    allowanceId: "store17-card1-allowance1",
    cardId: "card-1",
    assignedMinor: 500,
    expiresAt: expiry
  });
  assert.equal(allowance.status, 201);

  const tamperAllowance = await request(instance.base, "/allowances", {
    allowanceId: "store17-card2-allowance1",
    cardId: "card-2",
    assignedMinor: 500,
    expiresAt: expiry
  });
  assert.equal(tamperAllowance.status, 201);
  const tamperDb = new DatabaseSync(databasePath);
  tamperDb.prepare(
    "UPDATE offline_allowances SET signature='tampered' WHERE allowance_id=?"
  ).run(tamperAllowance.body.allowanceId);
  tamperDb.close();
  const rejectedTamperedAllowance = await request(instance.base, "/redemptions", {
    eventId: "tampered-redemption",
    cardId: "card-2",
    terminalId: "terminal-1",
    amountMinor: 100
  });
  assert.equal(rejectedTamperedAllowance.status, 409);
  assert.equal(rejectedTamperedAllowance.body.error, "INVALID_ALLOWANCE_SIGNATURE");

  centralOnline = false;
  const attempts = await Promise.all(Array.from({ length: 10 }, (_, index) =>
    request(instance.base, "/redemptions", {
      eventId: `redemption-${index}`,
      cardId: "card-1",
      terminalId: `terminal-${index}`,
      amountMinor: 100
    })
  ));
  assert.equal(attempts.filter((result) => result.status === 201).length, 5);
  assert.equal(attempts.filter((result) => result.status === 409).length, 5);

  const accepted = attempts.find((result) => result.status === 201);
  const duplicate = await request(instance.base, "/redemptions", {
    eventId: accepted.body.eventId,
    cardId: "card-1",
    terminalId: accepted.body.eventId.replace("redemption-", "terminal-"),
    amountMinor: 100
  });
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.body.duplicate, true);

  await closeGateway(instance);
  instance = await open();
  assert.equal((await request(instance.base, "/health")).body.queuedEvents, 5);
  const unavailable = await request(instance.base, "/sync", {});
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.body.queued, 5);

  centralOnline = true;
  const synced = await request(instance.base, "/sync", {});
  assert.equal(synced.status, 200);
  assert.equal(synced.body.synced, 5);
  assert.equal(synced.body.queued, 0);
  assert.equal((await request(instance.base, "/sync", {})).body.synced, 0);
  assert.equal(acceptedEvents.size, 5);
});

test("20 store gateways keep independent queues through an outage and restart", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "pos-gateways-"));
  const signingKeys = createAllowanceKeyPair("test-only-ledger-secret");
  let centralOnline = true;
  const acceptedEvents = new Set();
  const fetchImpl = async (url, options) => {
    if (!centralOnline) throw new Error("central API disconnected");
    const path = new URL(url).pathname;
    const body = options.body ? JSON.parse(options.body) : {};
    if (path === "/gift-cards/allowances/verification-key") {
      return new Response(JSON.stringify({
        algorithm: "Ed25519",
        keyId: signingKeys.keyId,
        publicKey: signingKeys.publicKey
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (path === "/gift-cards/allowances") {
      return new Response(JSON.stringify({
        ...body,
        keyId: signingKeys.keyId,
        signature: signAllowance(signingKeys.privateKey, signingKeys.keyId, body)
      }), { status: 201, headers: { "content-type": "application/json" } });
    }
    if (path === "/gift-cards/redeem-offline") {
      acceptedEvents.add(body.eventId);
      return new Response(JSON.stringify({ status: "approved" }), {
        status: 201,
        headers: { "content-type": "application/json" }
      });
    }
    throw new Error("unexpected central endpoint");
  };
  const open = async (index) => {
    const storeId = `store-${index}`;
    const gateway = createGateway({
      storeId,
      centralApiUrl: "http://central.invalid",
      databasePath: join(directory, `${storeId}.sqlite`),
      fetchImpl
    });
    return { ...(await startGateway(gateway)), gateway };
  };
  let stores = await Promise.all(
    Array.from({ length: 20 }, (_, index) => open(index))
  );
  t.after(async () => {
    await Promise.all(stores.map(closeGateway));
    rmSync(directory, { recursive: true, force: true });
  });

  const expiresAt = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString();
  const reservations = await Promise.all(stores.map((store, index) =>
    request(store.base, "/allowances", {
      allowanceId: `allowance-${index}`,
      cardId: `card-${index}`,
      assignedMinor: 500,
      expiresAt
    })
  ));
  assert.ok(reservations.every((result) => result.status === 201));

  centralOnline = false;
  const redemptions = await Promise.all(stores.map((store, storeIndex) =>
    Promise.all(Array.from({ length: 6 }, (_, attempt) =>
      request(store.base, "/redemptions", {
        eventId: `event-${storeIndex}-${attempt}`,
        cardId: `card-${storeIndex}`,
        terminalId: `terminal-${storeIndex}`,
        amountMinor: 100
      })
    ))
  ));
  for (const attempts of redemptions) {
    assert.equal(attempts.filter((result) => result.status === 201).length, 5);
    assert.equal(attempts.filter((result) => result.status === 409).length, 1);
  }

  const stoppedStores = stores;
  stores = [];
  await Promise.all(stoppedStores.map(closeGateway));
  stores = await Promise.all(Array.from({ length: 20 }, (_, index) => open(index)));
  const offlineSync = await Promise.all(stores.map((store) =>
    request(store.base, "/sync", {})
  ));
  assert.ok(offlineSync.every((result) =>
    result.status === 503 && result.body.queued === 5));

  centralOnline = true;
  const synced = await Promise.all(stores.map((store) =>
    request(store.base, "/sync", {})
  ));
  assert.ok(synced.every((result) =>
    result.status === 200 && result.body.synced === 5 && result.body.queued === 0));
  assert.equal(acceptedEvents.size, 100);
});
