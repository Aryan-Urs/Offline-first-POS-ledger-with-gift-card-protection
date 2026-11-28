"use strict";

const express = require("express");
const { DatabaseSync } = require("node:sqlite");
const { mkdirSync } = require("node:fs");
const { dirname, join } = require("node:path");
const {
  allowanceKeyIdFromBase64,
  verifyAllowance
} = require("../shared/allowance-signature");

function createGateway(options = {}) {
  const storeId = options.storeId || process.env.STORE_ID || "store-1";
  const centralApiUrl = options.centralApiUrl ||
    process.env.CENTRAL_API_URL || "http://localhost:3000";
  const databasePath = options.databasePath ||
    process.env.GATEWAY_DB_PATH || join(__dirname, "data", "gateway.sqlite");
  const fetchImpl = options.fetchImpl || fetch;

  if (databasePath !== ":memory:") {
    mkdirSync(dirname(databasePath), { recursive: true });
  }
  const db = new DatabaseSync(databasePath);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    PRAGMA busy_timeout=5000;
    PRAGMA foreign_keys=ON;

    CREATE TABLE IF NOT EXISTS offline_allowances (
      allowance_id TEXT PRIMARY KEY,
      card_id TEXT NOT NULL,
      store_id TEXT NOT NULL,
      assigned_minor INTEGER NOT NULL CHECK(assigned_minor > 0),
      used_minor INTEGER NOT NULL DEFAULT 0 CHECK(used_minor >= 0),
      expires_at TEXT NOT NULL,
      key_id TEXT,
      signature TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );

    CREATE INDEX IF NOT EXISTS offline_allowances_card_expiry
      ON offline_allowances(card_id, expires_at);

    CREATE TABLE IF NOT EXISTS outbox_events (
      event_id TEXT PRIMARY KEY,
      allowance_id TEXT NOT NULL REFERENCES offline_allowances(allowance_id),
      card_id TEXT NOT NULL,
      store_id TEXT NOT NULL,
      terminal_id TEXT NOT NULL,
      amount_minor INTEGER NOT NULL CHECK(amount_minor > 0),
      signature TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued'
        CHECK(status IN ('queued','synced','rejected')),
      error TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      synced_at TEXT
    );

    CREATE INDEX IF NOT EXISTS outbox_events_status_created
      ON outbox_events(status, created_at);

    CREATE TABLE IF NOT EXISTS verification_keys (
      key_id TEXT PRIMARY KEY,
      public_key TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
  `);
  const allowanceColumns = db.prepare("PRAGMA table_info(offline_allowances)").all();
  if (!allowanceColumns.some((column) => column.name === "key_id")) {
    db.exec("ALTER TABLE offline_allowances ADD COLUMN key_id TEXT");
  }

  const app = express();
  app.use(express.json({ limit: "16kb" }));
  const router = express.Router();
  const listAllowances = db.prepare(`
    SELECT allowance_id AS allowanceId, card_id AS cardId, store_id AS storeId,
           assigned_minor AS assignedMinor, used_minor AS usedMinor,
           expires_at AS expiresAt
    FROM offline_allowances
    WHERE store_id=? AND expires_at > ?
    ORDER BY expires_at, allowance_id
  `);
  const listOutbox = db.prepare(`
    SELECT event_id AS eventId, allowance_id AS allowanceId,
           card_id AS cardId, terminal_id AS terminalId,
           amount_minor AS amountMinor, status, error, created_at AS createdAt
    FROM outbox_events
    ORDER BY created_at, event_id
  `);
  const queuedCount = db.prepare(
    "SELECT COUNT(*) AS count FROM outbox_events WHERE status='queued'"
  );

  async function proxyCentral(req, res) {
    let response;
    try {
      const request = {
        method: req.method,
        signal: AbortSignal.timeout(10000)
      };
      if (req.body !== undefined) {
        request.headers = { "content-type": "application/json" };
        request.body = JSON.stringify(req.body);
      }
      response = await fetchImpl(new URL(req.path, centralApiUrl), request);
    } catch {
      return res.status(503).json({ error: "CENTRAL_API_UNAVAILABLE" });
    }
    res.status(response.status);
    res.type(response.headers.get("content-type") || "application/json");
    return res.send(await response.text());
  }

  router.get("/health", (_req, res) => {
    res.json({
      ok: true,
      storeId,
      queuedEvents: Number(queuedCount.get().count)
    });
  });

  router.get("/allowances", (_req, res) => {
    res.json(listAllowances.all(storeId, new Date().toISOString()).map((row) => ({
      ...row,
      remainingMinor: Number(row.assignedMinor) - Number(row.usedMinor)
    })));
  });

  router.get("/outbox", (_req, res) => {
    res.json(listOutbox.all());
  });

  router.get(["/dashboard", "/totals", "/gift-cards", "/loyalty"], proxyCentral);
  router.post(["/demo/load", "/read-model/rebuild"], proxyCentral);

  router.post("/allowances", async (req, res) => {
    const { allowanceId, cardId, assignedMinor, expiresAt } = req.body;
    const expiry = new Date(expiresAt);
    if (typeof allowanceId !== "string" || !allowanceId ||
        typeof cardId !== "string" || !cardId ||
        !Number.isSafeInteger(assignedMinor) || assignedMinor <= 0 ||
        Number.isNaN(expiry.getTime()) || expiry <= new Date() ||
        expiry.getTime() > Date.now() + 6 * 60 * 60 * 1000) {
      return res.status(400).json({ error: "INVALID_ALLOWANCE_REQUEST" });
    }

    let keyResponse;
    try {
      keyResponse = await fetchImpl(
        new URL("/gift-cards/allowances/verification-key", centralApiUrl),
        { signal: AbortSignal.timeout(10000) }
      );
    } catch (error) {
      return res.status(503).json({
        error: "CENTRAL_API_UNAVAILABLE",
        message: error.message
      });
    }
    if (!keyResponse.ok) {
      return res.status(502).json({ error: "ALLOWANCE_VERIFICATION_KEY_UNAVAILABLE" });
    }
    const key = await keyResponse.json();
    if (key.algorithm !== "Ed25519" ||
        typeof key.keyId !== "string" ||
        allowanceKeyIdFromBase64(key.publicKey) !== key.keyId) {
      return res.status(502).json({ error: "INVALID_ALLOWANCE_VERIFICATION_KEY" });
    }

    let response;
    try {
      response = await fetchImpl(new URL("/gift-cards/allowances", centralApiUrl), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          allowanceId,
          cardId,
          storeId,
          assignedMinor,
          expiresAt: expiry.toISOString()
        }),
        signal: AbortSignal.timeout(10000)
      });
    } catch (error) {
      return res.status(503).json({
        error: "CENTRAL_API_UNAVAILABLE",
        message: error.message
      });
    }

    const result = await response.json();
    if (!response.ok) return res.status(response.status).json(result);
    if (result.keyId !== key.keyId ||
        result.allowanceId !== allowanceId ||
        result.cardId !== cardId ||
        result.storeId !== storeId ||
        result.assignedMinor !== assignedMinor ||
        result.expiresAt !== expiry.toISOString() ||
        !verifyAllowance(key.publicKey, key.keyId, result.signature, result)) {
      return res.status(502).json({ error: "INVALID_CENTRAL_ALLOWANCE_SIGNATURE" });
    }

    db.prepare(`
      INSERT INTO verification_keys (key_id, public_key)
      VALUES (?, ?)
      ON CONFLICT(key_id) DO NOTHING
    `).run(key.keyId, key.publicKey);
    const savedKey = db.prepare(
      "SELECT public_key FROM verification_keys WHERE key_id=?"
    ).get(key.keyId);
    if (!savedKey || savedKey.public_key !== key.publicKey) {
      return res.status(409).json({ error: "LOCAL_VERIFICATION_KEY_CONFLICT" });
    }
    db.prepare(`
      INSERT INTO offline_allowances
        (allowance_id, card_id, store_id, assigned_minor, expires_at, key_id, signature)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(allowance_id) DO NOTHING
    `).run(result.allowanceId, result.cardId, result.storeId,
      result.assignedMinor, result.expiresAt, result.keyId, result.signature);
    const saved = db.prepare(`
      SELECT card_id, store_id, assigned_minor, expires_at, key_id, signature
      FROM offline_allowances WHERE allowance_id=?
    `).get(result.allowanceId);
    if (!saved || saved.card_id !== result.cardId ||
        saved.store_id !== storeId ||
        Number(saved.assigned_minor) !== result.assignedMinor ||
        saved.expires_at !== result.expiresAt ||
        saved.key_id !== result.keyId ||
        saved.signature !== result.signature) {
      return res.status(409).json({ error: "LOCAL_ALLOWANCE_CONFLICT" });
    }
    return res.status(response.status).json(result);
  });

  router.post("/redemptions", (req, res) => {
    const { eventId, cardId, terminalId, amountMinor } = req.body;
    if (typeof eventId !== "string" || !eventId ||
        typeof cardId !== "string" || !cardId ||
        typeof terminalId !== "string" || !terminalId ||
        !Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
      return res.status(400).json({ error: "INVALID_LOCAL_REDEMPTION" });
    }

    try {
      db.exec("BEGIN IMMEDIATE");
      const previous = db.prepare(`
        SELECT allowance_id, card_id, store_id, terminal_id, amount_minor
        FROM outbox_events WHERE event_id=?
      `).get(eventId);
      if (previous) {
        db.exec("ROLLBACK");
        if (previous.card_id !== cardId || previous.store_id !== storeId ||
            previous.terminal_id !== terminalId ||
            Number(previous.amount_minor) !== amountMinor) {
          return res.status(409).json({ error: "REDEMPTION_ID_CONFLICT" });
        }
        return res.status(200).json({ eventId, status: previous.status, duplicate: true });
      }

      const now = new Date().toISOString();
      const allowance = db.prepare(`
        SELECT allowance_id, card_id, store_id, assigned_minor, used_minor,
               expires_at, key_id, signature
        FROM offline_allowances
        WHERE card_id=? AND store_id=? AND expires_at > ?
          AND assigned_minor-used_minor >= ?
        ORDER BY expires_at, allowance_id
        LIMIT 1
      `).get(cardId, storeId, now, amountMinor);
      if (!allowance) {
        db.exec("ROLLBACK");
        return res.status(409).json({ error: "NO_OFFLINE_ALLOWANCE" });
      }
      const update = db.prepare(`
        UPDATE offline_allowances
        SET used_minor=used_minor+?
        WHERE allowance_id=? AND assigned_minor-used_minor >= ?
      `).run(amountMinor, allowance.allowance_id, amountMinor);
      if (Number(update.changes) !== 1) {
        db.exec("ROLLBACK");
        return res.status(409).json({ error: "OFFLINE_ALLOWANCE_EXHAUSTED" });
      }
      const verificationKey = allowance.key_id &&
        db.prepare("SELECT public_key FROM verification_keys WHERE key_id=?")
          .get(allowance.key_id);
      if (!verificationKey ||
          !verifyAllowance(
            verificationKey.public_key,
            allowance.key_id,
            allowance.signature,
            {
              allowanceId: allowance.allowance_id,
              cardId: allowance.card_id,
              storeId: allowance.store_id,
              assignedMinor: Number(allowance.assigned_minor),
              expiresAt: allowance.expires_at
            }
          )) {
        db.exec("ROLLBACK");
        return res.status(409).json({ error: "INVALID_ALLOWANCE_SIGNATURE" });
      }
      db.prepare(`
        INSERT INTO outbox_events
          (event_id, allowance_id, card_id, store_id, terminal_id,
           amount_minor, signature)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(eventId, allowance.allowance_id, cardId, storeId, terminalId,
        amountMinor, allowance.signature);
      db.exec("COMMIT");
      return res.status(201).json({
        eventId,
        allowanceId: allowance.allowance_id,
        status: "queued",
        remainingMinor: Number(allowance.assigned_minor) -
          Number(allowance.used_minor) - amountMinor
      });
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  });

  router.post("/sync", async (_req, res) => {
    const events = db.prepare(`
      SELECT event_id AS eventId, allowance_id AS allowanceId,
             card_id AS cardId, store_id AS storeId,
             terminal_id AS terminalId, amount_minor AS amountMinor,
             signature
      FROM outbox_events WHERE status='queued'
      ORDER BY created_at, event_id LIMIT 100
    `).all();
    let synced = 0;
    let rejected = 0;
    let centralUnavailable = false;

    for (const event of events) {
      let response;
      try {
        response = await fetchImpl(
          new URL("/gift-cards/redeem-offline", centralApiUrl),
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(event),
            signal: AbortSignal.timeout(10000)
          }
        );
      } catch {
        centralUnavailable = true;
        break;
      }
      const result = await response.json();
      if (response.ok) {
        db.prepare(`
          UPDATE outbox_events SET status='synced', synced_at=?, error=NULL
          WHERE event_id=? AND status='queued'
        `).run(new Date().toISOString(), event.eventId);
        synced += 1;
      } else if (response.status < 500) {
        db.prepare(`
          UPDATE outbox_events SET status='rejected', error=?
          WHERE event_id=? AND status='queued'
        `).run(result.error || `HTTP_${response.status}`, event.eventId);
        rejected += 1;
      } else {
        centralUnavailable = true;
        break;
      }
    }

    const remaining = Number(queuedCount.get().count);
    const status = centralUnavailable ? 503 : 200;
    return res.status(status).json({
      synced,
      rejected,
      queued: remaining,
      error: centralUnavailable ? "CENTRAL_API_UNAVAILABLE" : undefined
    });
  });

  app.use("/gateway", router);
  app.use(router);

  const publicDir = join(__dirname, "public");
  app.use(express.static(publicDir));
  app.get(/.*/, (_req, res) => res.sendFile(join(publicDir, "index.html")));

  return {
    app,
    close() {
      db.close();
    }
  };
}

if (require.main === module) {
  const gateway = createGateway();
  const port = Number(process.env.PORT || 3101);
  const server = gateway.app.listen(port, "0.0.0.0", () => {
    console.log(`Store gateway listening on port ${port}`);
  });
  function shutdown() {
    server.close(() => {
      gateway.close();
      process.exit(0);
    });
  }
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

module.exports = { createGateway };
