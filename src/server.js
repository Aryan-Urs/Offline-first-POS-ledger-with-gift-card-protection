"use strict";

const express = require("express");
const crypto = require("crypto");
const { Pool } = require("pg");
const {
  createCardStateHash,
  hmacState,
  businessDate,
  loyaltyBalance,
  spreadMinor,
  worstOfflineOverspend
} = require("./core");

const app = express();
app.use(express.json({ limit: "10mb" }));

const pool = new Pool({
  connectionString: process.env.DATABASE_URL ||
    "postgres://pos:pos@localhost:5432/pos"
});
const secret = process.env.LEDGER_SIGNING_SECRET || "change-me-for-demo";

async function rebuildTotals(client) {
  const closedResult = await client.query(
    "SELECT store_id,business_date FROM store_day_totals WHERE closed=true"
  );
  const closed = new Map();
  for (const row of closedResult.rows) {
    closed.set(`${row.store_id}|${row.business_date.toISOString().slice(0, 10)}`, true);
  }

  await client.query("TRUNCATE store_day_totals");
  const result = await client.query(`
    SELECT event_id, store_id, occurred_at, event_type, payload
    FROM ledger_events
    ORDER BY occurred_at, terminal_sequence, event_id
  `);

  const sales = new Map();
  const pending = new Map();
  const totals = new Map();

  function pendingKey(saleId) {
    return `sale:${saleId}`;
  }

  function targetDate(storeId, originalDate) {
    if (!closed.has(`${storeId}|${originalDate}`)) return originalDate;
    const date = new Date(`${originalDate}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + 1);
    return date.toISOString().slice(0, 10);
  }

  function add(storeId, originalDate, amount) {
    const date = targetDate(storeId, originalDate);
    const adjustment = date !== originalDate;
    const key = `${storeId}|${date}`;
    const row = totals.get(key) || { storeId, date, total: 0, adjustment: 0 };
    if (adjustment) row.adjustment += amount;
    else row.total += amount;
    totals.set(key, row);
  }

  for (const row of result.rows) {
    const payload = row.payload;
    const originalDate = payload.businessDate || businessDate(row.occurred_at);

    if (row.event_type === "sale") {
      const saleId = payload.saleId || row.event_id;
      const sale = {
        storeId: row.store_id,
        date: originalDate,
        amount: payload.amountMinor,
        voided: false
      };
      sales.set(saleId, sale);
      const waiting = pending.get(pendingKey(saleId));
      if (!waiting?.void) add(row.store_id, originalDate, payload.amountMinor);
      if (!waiting?.void) {
        for (const returnEvent of waiting?.returns || []) {
          add(returnEvent.storeId, returnEvent.originalDate, -returnEvent.amount);
        }
      }

      async function applyEventProjection(client, event, acceptedPayload) {
        const payload = acceptedPayload || {};
        const originalDate = payload.businessDate ||
          businessDate(event.occurredAt);
        const closed = await client.query(`
          SELECT closed FROM store_day_totals
          WHERE store_id=$1 AND business_date=$2
        `, [event.storeId, originalDate]);
        let targetDate = originalDate;
        let adjustment = false;
        if (closed.rowCount && closed.rows[0].closed) {
          const date = new Date(`${originalDate}T00:00:00Z`);
          date.setUTCDate(date.getUTCDate() + 1);
          targetDate = date.toISOString().slice(0, 10);
          adjustment = true;
        }

        async function addTotal(amount) {
          await client.query(`
            INSERT INTO store_day_totals
              (store_id,business_date,total_minor,adjustment_minor,closed)
            VALUES ($1,$2,$3,$4,false)
            ON CONFLICT (store_id,business_date) DO UPDATE SET
              total_minor=store_day_totals.total_minor+EXCLUDED.total_minor,
              adjustment_minor=store_day_totals.adjustment_minor+EXCLUDED.adjustment_minor
          `, [event.storeId, targetDate,
            adjustment ? 0 : amount,
            adjustment ? amount : 0]);
        }

        if (event.type === "sale") {
          const saleId = payload.saleId || event.eventId;
          await client.query(`
            INSERT INTO reference_states
              (reference_id,store_id,business_date,event_type,amount_minor,voided)
            VALUES ($1,$2,$3,'sale',$4,false)
            ON CONFLICT (reference_id) DO NOTHING
          `, [saleId, event.storeId, originalDate, Number(payload.amountMinor || 0)]);

          const voidAction = await client.query(`
            SELECT 1 FROM pending_actions
            WHERE reference_type='void' AND reference_id=$1
            LIMIT 1
          `, [saleId]);
          if (!voidAction.rowCount) {
            await addTotal(Number(payload.amountMinor || 0));
          }

          const returnActions = await client.query(`
            SELECT event_id,store_id,amount_minor,business_date
            FROM pending_actions
            WHERE reference_type='return' AND reference_id=$1
          `, [saleId]);
          for (const action of returnActions.rows) {
            await client.query(`
              INSERT INTO store_day_totals
                (store_id,business_date,total_minor,adjustment_minor,closed)
              VALUES ($1,$2,$3,0,false)
              ON CONFLICT (store_id,business_date) DO UPDATE SET
                total_minor=store_day_totals.total_minor+EXCLUDED.total_minor
            `, [action.store_id, action.business_date, -action.amount_minor]);
            await client.query("DELETE FROM pending_actions WHERE event_id=$1",
              [action.event_id]);
          }
        } else if (event.type === "return") {
          const saleId = payload.saleId;
          const sale = await client.query(
            "SELECT * FROM reference_states WHERE reference_id=$1",
            [saleId]
          );
          if (!sale.rowCount) {
            await client.query(`
              INSERT INTO pending_actions
                (event_id,reference_type,reference_id,store_id,business_date,amount_minor)
              VALUES ($1,'return',$2,$3,$4,$5)
              ON CONFLICT (event_id) DO NOTHING
            `, [event.eventId, saleId, event.storeId, originalDate,
              Number(payload.amountMinor || 0)]);
          } else if (!sale.rows[0].voided) {
            await addTotal(-Number(payload.amountMinor || 0));
          }
        } else if (event.type === "void") {
          const saleId = payload.saleId;
          const sale = await client.query(
            "SELECT * FROM reference_states WHERE reference_id=$1",
            [saleId]
          );
          if (!sale.rowCount) {
            await client.query(`
              INSERT INTO pending_actions
                (event_id,reference_type,reference_id,store_id,business_date,amount_minor)
              VALUES ($1,'void',$2,$3,$4,$5)
              ON CONFLICT (event_id) DO NOTHING
            `, [event.eventId, saleId, event.storeId, originalDate,
              Number(payload.amountMinor || 0)]);
          } else if (!sale.rows[0].voided) {
            await client.query(
              "UPDATE reference_states SET voided=true WHERE reference_id=$1",
              [saleId]
            );
            await addTotal(-Number(sale.rows[0].amount_minor));
          }
        }
      }
      pending.delete(pendingKey(saleId));
    } else if (row.event_type === "return") {
      const sale = sales.get(payload.saleId);
      if (!sale) {
        const waiting = pending.get(pendingKey(payload.saleId)) || { returns: [], void: false };
        waiting.returns.push({
          storeId: row.store_id,
          originalDate,
          amount: payload.amountMinor
        });
        pending.set(pendingKey(payload.saleId), waiting);
      } else {
        add(row.store_id, originalDate, -payload.amountMinor);
      }
    } else if (row.event_type === "void") {
      const sale = sales.get(payload.saleId);
      if (!sale) {
        const waiting = pending.get(pendingKey(payload.saleId)) || { returns: [], void: false };
        waiting.void = true;
        pending.set(pendingKey(payload.saleId), waiting);
      } else {
        if (!sale.voided) {
          sale.voided = true;
          add(sale.storeId, sale.date, -sale.amount);
        }
      }
    }
  }

  for (const row of totals.values()) {
    await client.query(`
      INSERT INTO store_day_totals
        (store_id,business_date,total_minor,adjustment_minor,closed)
      VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (store_id,business_date) DO UPDATE
      SET total_minor=EXCLUDED.total_minor,
          adjustment_minor=EXCLUDED.adjustment_minor,
          closed=EXCLUDED.closed
    `, [row.storeId, row.date, row.total, row.adjustment,
      closed.has(`${row.storeId}|${row.date}`)]);
  }

  for (const key of closed.keys()) {
    const [storeId, date] = key.split("|");
    await client.query(`
      INSERT INTO store_day_totals
        (store_id,business_date,total_minor,adjustment_minor,closed)
      VALUES ($1,$2,0,0,true)
      ON CONFLICT (store_id,business_date) DO UPDATE SET closed=true
    `, [storeId, date]);
  }
}

app.get("/health", (_req, res) => res.json({ ok: true }));

app.get("/dashboard", async (_req, res) => {
  const [events, gifts, loyalty, totals, snapshots] = await Promise.all([
    pool.query("SELECT COUNT(*) count FROM ledger_events"),
    pool.query(`
      SELECT COUNT(*) cards,
             COUNT(*) FILTER (WHERE flagged) flagged
      FROM gift_cards
    `),
    pool.query(`
      SELECT COUNT(*) accounts,
             COALESCE(SUM(earn_minor-burn_minor),0) balance
      FROM loyalty_accounts
    `),
    pool.query(`
      SELECT COUNT(*) store_days,
             COALESCE(SUM(total_minor),0) sales,
             COALESCE(SUM(adjustment_minor),0) adjustments,
             COUNT(*) FILTER (WHERE closed) closed_days
      FROM store_day_totals
    `),
    pool.query("SELECT COUNT(*) count FROM ledger_snapshots")
  ]);

  res.json({
    eventCount: Number(events.rows[0].count),
    giftCards: Number(gifts.rows[0].cards),
    flaggedGiftCards: Number(gifts.rows[0].flagged),
    loyaltyAccounts: Number(loyalty.rows[0].accounts),
    loyaltyBalance: Number(loyalty.rows[0].balance),
    storeDays: Number(totals.rows[0].store_days),
    netSales: Number(totals.rows[0].sales),
    adjustments: Number(totals.rows[0].adjustments),
    closedDays: Number(totals.rows[0].closed_days),
    snapshots: Number(snapshots.rows[0].count)
  });
});

app.get("/gift-cards", async (_req, res) => {
  const result = await pool.query(`
    SELECT card_id,balance_minor,offline_mode,per_card_limit_minor,
           hard_overspend_limit_minor,flagged,version
    FROM gift_cards
    ORDER BY card_id
  `);
  res.json(result.rows);
});

app.get("/loyalty", async (_req, res) => {
  const result = await pool.query(`
    SELECT account_id,earn_minor,burn_minor,
           (earn_minor-burn_minor) AS balance_minor,
           last_negative_policy
    FROM loyalty_accounts
    ORDER BY account_id
  `);
  res.json(result.rows);
});

app.post("/demo/load", async (_req, res) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const sample = [
      ["store-12", "2026-11-27", 42850, 450, true],
      ["store-12", "2026-11-28", 55120, 0, false],
      ["store-18", "2026-11-27", 37200, 0, true],
      ["store-18", "2026-11-28", 48990, 1250, false],
      ["store-43", "2026-11-28", 62640, 0, false],
      ["store-86", "2026-11-28", 29410, -900, false]
    ];

    for (const [storeId, date, sales, adjustment, closed] of sample) {
      await client.query(`
        INSERT INTO store_day_totals
          (store_id,business_date,total_minor,adjustment_minor,closed)
        VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (store_id,business_date) DO UPDATE SET
          total_minor=EXCLUDED.total_minor,
          adjustment_minor=EXCLUDED.adjustment_minor,
          closed=EXCLUDED.closed
      `, [storeId, date, sales, adjustment, closed]);
    }

    const events = [
      ["demo-sale-101", "terminal-101", "store-12", "sale", "2026-11-27T14:10:00Z", 101, "sale-s-101", 12500],
      ["demo-sale-102", "terminal-102", "store-12", "sale", "2026-11-28T11:20:00Z", 102, "sale-s-102", 9800],
      ["demo-sale-103", "terminal-103", "store-18", "sale", "2026-11-27T16:30:00Z", 103, "sale-s-103", 7400],
      ["demo-sale-104", "terminal-104", "store-43", "sale", "2026-11-28T15:45:00Z", 104, "sale-s-104", 18650],
      ["demo-sale-105", "terminal-105", "store-86", "sale", "2026-11-28T18:05:00Z", 105, "sale-s-105", 11200]
    ];
    for (const [eventId, terminalId, storeId, type, occurredAt, sequence, saleId, amountMinor] of events) {
      await client.query(`
        INSERT INTO ledger_events
          (event_id,terminal_id,store_id,event_type,occurred_at,
           terminal_sequence,payload,payload_hash,signature,processed_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,now())
        ON CONFLICT (event_id) DO NOTHING
      `, [eventId, terminalId, storeId, type, occurredAt, sequence,
        { saleId, amountMinor, businessDate: occurredAt.slice(0, 10)},
        crypto.createHash("sha256").update(JSON.stringify({ saleId, amountMinor })).digest("hex"),
        hmacState(secret, { eventId, saleId, amountMinor })]);
    }

    const cards = [
      ["GC-DEMO-001", 3000, "lease", 500, 500, false],
      ["GC-DEMO-002", 750, "per-card", 250, 250, true],
      ["GC-DEMO-003", 5000, "mixed", 1000, 1000, false]
    ];
    for (const [cardId, balance, mode, perCardLimit, hardLimit, flagged] of cards) {
      const hash = createCardStateHash(secret, cardId, balance, 0);
      await client.query(`
        INSERT INTO gift_cards
          (card_id,balance_minor,version,balance_hash,offline_mode,
           per_card_limit_minor,hard_overspend_limit_minor,flagged)
        VALUES ($1,$2,0,$3,$4,$5,$6,$7)
        ON CONFLICT (card_id) DO UPDATE SET
          balance_minor=EXCLUDED.balance_minor,
          balance_hash=EXCLUDED.balance_hash,
          offline_mode=EXCLUDED.offline_mode,
          per_card_limit_minor=EXCLUDED.per_card_limit_minor,
          hard_overspend_limit_minor=EXCLUDED.hard_overspend_limit_minor,
          flagged=EXCLUDED.flagged
      `, [cardId, balance, hash, mode, perCardLimit, hardLimit, flagged]);
    }

    await client.query(`
      INSERT INTO offline_allowances
        (allowance_id,card_id,store_id,assigned_minor,used_minor,expires_at)
      VALUES
        ('allow-001','GC-DEMO-001','store-12',500,500,now()+interval '6 hours'),
        ('allow-002','GC-DEMO-001','store-18',500,300,now()+interval '6 hours'),
        ('allow-003','GC-DEMO-002','store-43',250,250,now()+interval '6 hours')
      ON CONFLICT (allowance_id) DO UPDATE SET
        used_minor=EXCLUDED.used_minor
    `);

    await client.query(`
      INSERT INTO loyalty_accounts
        (account_id,earn_minor,burn_minor,last_negative_policy)
      VALUES
        ('LOYALTY-1001',5200,3000,'allow_negative'),
        ('LOYALTY-1002',1800,2100,'allow_negative'),
        ('LOYALTY-1003',9000,4000,'allow_negative')
      ON CONFLICT (account_id) DO UPDATE SET
        earn_minor=EXCLUDED.earn_minor,
        burn_minor=EXCLUDED.burn_minor,
        last_negative_policy=EXCLUDED.last_negative_policy
    `);

    await rebuildTotals(client);
    await client.query("COMMIT");
    res.status(201).json({
      loaded: true,
      storeDays: sample.length,
      events: events.length,
      giftCards: cards.length,
      loyaltyAccounts: 3
    });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});

app.post("/gift-cards", async (req, res) => {
  const { cardId, balanceMinor, offlineMode = "lease",
    perCardLimitMinor = 0, hardOverspendLimitMinor = 0 } = req.body;
  if (!cardId || !Number.isInteger(balanceMinor) || balanceMinor < 0) {
    return res.status(400).json({ error: "INVALID_CARD" });
  }
  const hash = createCardStateHash(secret, cardId, balanceMinor, 0);
  await pool.query(`
    INSERT INTO gift_cards
      (card_id,balance_minor,version,balance_hash,offline_mode,
       per_card_limit_minor,hard_overspend_limit_minor)
    VALUES ($1,$2,0,$3,$4,$5,$6)
    ON CONFLICT (card_id) DO UPDATE SET
      balance_minor=EXCLUDED.balance_minor,
      version=0,balance_hash=EXCLUDED.balance_hash,
      offline_mode=EXCLUDED.offline_mode,
      per_card_limit_minor=EXCLUDED.per_card_limit_minor,
      hard_overspend_limit_minor=EXCLUDED.hard_overspend_limit_minor
  `, [cardId, balanceMinor, hash, offlineMode,
    perCardLimitMinor, hardOverspendLimitMinor]);
  res.status(201).json({ cardId, balanceMinor, version: 0 });
});

app.post("/gift-cards/redeem-online", async (req, res) => {
  const { eventId, cardId, storeId, terminalId, amountMinor, balanceHash } = req.body;
  if (!eventId || !cardId || !Number.isInteger(amountMinor) || amountMinor <= 0) {
    return res.status(400).json({ error: "INVALID_REDEMPTION" });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const duplicate = await client.query(
      "SELECT 1 FROM gift_card_redemptions WHERE event_id=$1",
      [eventId]
    );
    if (duplicate.rowCount) {
      await client.query("ROLLBACK");
      return res.status(200).json({ status: "duplicate", eventId });
    }

    const card = await client.query(
      "SELECT * FROM gift_cards WHERE card_id=$1 FOR UPDATE",
      [cardId]
    );
    if (!card.rowCount) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "CARD_NOT_FOUND" });
    }
    const row = card.rows[0];
    const expectedHash = createCardStateHash(secret, cardId,
      row.balance_minor, row.version);
    if (balanceHash && balanceHash !== expectedHash) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "STALE_CARD_STATE" });
    }
    if (row.balance_minor < amountMinor) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "INSUFFICIENT_FUNDS" });
    }

    const newBalance = row.balance_minor - amountMinor;
    const newVersion = row.version + 1;
    const newHash = createCardStateHash(secret, cardId, newBalance, newVersion);
    await client.query(`
      UPDATE gift_cards
      SET balance_minor=$1, version=$2, balance_hash=$3
      WHERE card_id=$4
    `, [newBalance, newVersion, newHash, cardId]);
    await client.query(`
      INSERT INTO gift_card_redemptions
        (event_id,card_id,store_id,terminal_id,amount_minor,online,signature,settled)
      VALUES ($1,$2,$3,$4,$5,true,$6,true)
    `, [eventId, cardId, storeId || "", terminalId || "",
      amountMinor, hmacState(secret, { eventId, cardId, amountMinor })]);
    await client.query("COMMIT");
    return res.status(201).json({
      status: "approved",
      eventId,
      balanceMinor: newBalance,
      version: newVersion,
      balanceHash: newHash
    });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});

app.post("/gift-cards/allowances", async (req, res) => {
  const { allowanceId, cardId, storeId, assignedMinor, expiresAt } = req.body;
  if (!allowanceId || !cardId || !storeId ||
      !Number.isInteger(assignedMinor) || assignedMinor < 0) {
    return res.status(400).json({ error: "INVALID_ALLOWANCE" });
  }
  const card = await pool.query(
    "SELECT * FROM gift_cards WHERE card_id=$1",
    [cardId]
  );
  if (!card.rowCount) {
    return res.status(404).json({ error: "CARD_NOT_FOUND" });
  }
  const cardRow = card.rows[0];
  if (cardRow.offline_mode === "per-card" &&
      cardRow.per_card_limit_minor > 0 &&
      assignedMinor > cardRow.per_card_limit_minor) {
    return res.status(409).json({ error: "PER_CARD_LIMIT_EXCEEDED" });
  }
  if (cardRow.offline_mode === "mixed" &&
      cardRow.per_card_limit_minor > 0 &&
      assignedMinor > cardRow.per_card_limit_minor) {
    return res.status(409).json({ error: "PER_CARD_LIMIT_EXCEEDED" });
  }
  const issued = await pool.query(
    "SELECT COALESCE(SUM(assigned_minor),0) total FROM offline_allowances WHERE card_id=$1",
    [cardId]
  );
  const issuedTotal = Number(issued.rows[0].total);
  if (issuedTotal + assignedMinor >
      cardRow.balance_minor + cardRow.hard_overspend_limit_minor) {
    return res.status(409).json({ error: "HARD_OVERSPEND_LIMIT_EXCEEDED" });
  }
  const result = await pool.query(`
    INSERT INTO offline_allowances
      (allowance_id,card_id,store_id,assigned_minor,expires_at)
    VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT (allowance_id) DO NOTHING
  `, [allowanceId, cardId, storeId, assignedMinor, expiresAt]);
  const signature = hmacState(secret,
    { allowanceId, cardId, storeId, assignedMinor, expiresAt });
  res.status(result.rowCount ? 201 : 200).json({
    allowanceId, cardId, storeId, assignedMinor, expiresAt, signature
  });
});

app.post("/gift-cards/redeem-offline", async (req, res) => {
  const { eventId, allowanceId, cardId, storeId, terminalId,
    amountMinor, signature } = req.body;
  if (!eventId || !allowanceId || !cardId ||
      !Number.isInteger(amountMinor) || amountMinor <= 0) {
    return res.status(400).json({ error: "INVALID_OFFLINE_REDEMPTION" });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const duplicate = await client.query(
      "SELECT 1 FROM gift_card_redemptions WHERE event_id=$1",
      [eventId]
    );
    if (duplicate.rowCount) {
      await client.query("ROLLBACK");
      return res.status(200).json({ status: "duplicate", eventId });
    }
    const allowance = await client.query(`
      SELECT * FROM offline_allowances
      WHERE allowance_id=$1 AND card_id=$2 AND store_id=$3
      FOR UPDATE
    `, [allowanceId, cardId, storeId]);
    if (!allowance.rowCount || allowance.rows[0].revoked) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "INVALID_ALLOWANCE" });
    }
    const row = allowance.rows[0];
    if (row.used_minor + amountMinor > row.assigned_minor ||
        new Date(row.expires_at) < new Date()) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "OFFLINE_LIMIT_EXCEEDED" });
    }
    await client.query(
      "UPDATE offline_allowances SET used_minor=used_minor+$1 WHERE allowance_id=$2",
      [amountMinor, allowanceId]
    );
    await client.query(`
      INSERT INTO gift_card_redemptions
        (event_id,card_id,store_id,terminal_id,amount_minor,online,signature,settled)
      VALUES ($1,$2,$3,$4,$5,false,$6,false)
    `, [eventId, cardId, storeId, terminalId || "", amountMinor, signature]);
    await client.query("COMMIT");
    return res.status(201).json({ status: "approved", eventId, remaining:
      row.assigned_minor - row.used_minor - amountMinor });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});

app.post("/gift-cards/reconcile", async (req, res) => {
  const { cardId } = req.body;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const card = await client.query("SELECT * FROM gift_cards WHERE card_id=$1 FOR UPDATE", [cardId]);
    if (!card.rowCount) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "CARD_NOT_FOUND" });
    }
    const sum = await client.query(`
      SELECT COALESCE(SUM(amount_minor),0) total
      FROM gift_card_redemptions
      WHERE card_id=$1 AND online=false AND settled=false
    `, [cardId]);
    const unsettled = await client.query(`
      SELECT COUNT(*) count FROM gift_card_redemptions
      WHERE card_id=$1 AND settled=false
    `, [cardId]);
    const row = card.rows[0];
    const total = Number(sum.rows[0].total);
    const overspend = Math.max(0, total - row.balance_minor);
    const beyondLimit = overspend > row.hard_overspend_limit_minor;
    const remaining = Math.max(row.balance_minor - total, 0);
    const newVersion = row.version + 1;
    const newHash = createCardStateHash(secret, cardId, remaining, newVersion);
    await client.query(`
      UPDATE gift_cards
      SET balance_minor=$1,
          version=$2,
          balance_hash=$3,
          flagged=$4
      WHERE card_id=$5
    `, [remaining, newVersion, newHash, beyondLimit, cardId]);
    await client.query(
      "UPDATE gift_card_redemptions SET settled=true WHERE card_id=$1",
      [cardId]
    );
    await client.query("COMMIT");
    res.json({
      cardId,
      reconciledMinor: total,
      overspendMinor: overspend,
      flagged: beyondLimit,
      unsettledOfflineEvents: Number(unsettled.rows[0].count)
    });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});

app.post("/events/batch", async (req, res) => {
  const { events } = req.body;
  if (!Array.isArray(events) || events.length === 0) {
    return res.status(400).json({ error: "INVALID_BATCH" });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    let accepted = 0;
    let duplicates = 0;
    for (const event of events) {
      if (!event.eventId || !event.terminalId || !event.storeId ||
          !event.type || !Number.isInteger(event.terminalSequence) ||
          typeof event.occurredAt !== "string") {
        throw Object.assign(new Error("INVALID_EVENT"), { status: 400 });
      }
      const payloadHash = crypto.createHash("sha256")
        .update(JSON.stringify(event.payload || {})).digest("hex");
      const inserted = await client.query(`
        INSERT INTO ledger_events
          (event_id,terminal_id,store_id,event_type,occurred_at,
           terminal_sequence,payload,payload_hash,signature)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
        ON CONFLICT (event_id) DO NOTHING
      `, [event.eventId, event.terminalId, event.storeId, event.type,
        event.occurredAt, event.terminalSequence, event.payload || {},
        payloadHash, event.signature || null]);
      if (!inserted.rowCount) duplicates += 1;
      else {
        accepted += 1;
        await applyEventProjection(client, {
          eventId: event.eventId,
          storeId: event.storeId,
          occurredAt: event.occurredAt,
          type: event.type
        }, event.payload || {});
        if (event.type === "loyalty_earn" || event.type === "loyalty_burn") {
          const accountId = event.payload.accountId;
          const points = Number(event.payload.pointsMinor || event.payload.amountMinor || 0);
          if (!accountId || !Number.isInteger(points) || points < 0) {
            throw Object.assign(new Error("INVALID_LOYALTY_EVENT"), { status: 400 });
          }
          await client.query(`
            INSERT INTO loyalty_accounts
              (account_id,earn_minor,burn_minor)
            VALUES ($1,$2,$3)
            ON CONFLICT (account_id) DO UPDATE SET
              earn_minor=loyalty_accounts.earn_minor+EXCLUDED.earn_minor,
              burn_minor=loyalty_accounts.burn_minor+EXCLUDED.burn_minor
          `, [accountId,
            event.type === "loyalty_earn" ? points : 0,
            event.type === "loyalty_burn" ? points : 0]);
        }
        if (event.type === "giftcard_redeem") {
          const cardId = event.payload.cardId;
          const amount = Number(event.payload.amountMinor);
          if (!cardId || !Number.isInteger(amount) || amount <= 0) {
            throw Object.assign(new Error("INVALID_GIFT_CARD_EVENT"), { status: 400 });
          }
          await client.query(`
            INSERT INTO gift_card_redemptions
              (event_id,card_id,store_id,terminal_id,amount_minor,online,signature,settled)
            VALUES ($1,$2,$3,$4,$5,$6,$7,false)
            ON CONFLICT (event_id) DO NOTHING
          `, [event.eventId, cardId, event.storeId, event.terminalId,
            amount, event.payload.online === true, event.signature || null]);
        }
      }
    }
    await client.query("COMMIT");
    res.status(202).json({ accepted, duplicates });
  } catch (error) {
    await client.query("ROLLBACK");
    if (error.status) return res.status(error.status).json({ error: error.message });
    throw error;
  } finally {
    client.release();
  }
});

app.post("/business-days/close", async (req, res) => {
  const { storeId, businessDate } = req.body;
  await pool.query(`
    INSERT INTO store_day_totals
      (store_id,business_date,total_minor,adjustment_minor,closed)
    VALUES ($1,$2,0,0,true)
    ON CONFLICT (store_id,business_date) DO UPDATE
    SET closed=true
  `, [storeId, businessDate]);
  res.json({ storeId, businessDate, closed: true });
});

app.get("/totals", async (req, res) => {
  const result = await pool.query(`
    SELECT store_id,business_date,total_minor,adjustment_minor,closed
    FROM store_day_totals
    WHERE ($1='' OR store_id=$1)
    ORDER BY business_date DESC,store_id
  `, [req.query.storeId || ""]);
  res.json(result.rows);
});

app.post("/loyalty/merge", async (req, res) => {
  const { accountId, earnMinor = 0, burnMinor = 0 } = req.body;
  if (!accountId || !Number.isInteger(earnMinor) ||
      !Number.isInteger(burnMinor) || earnMinor < 0 || burnMinor < 0) {
    return res.status(400).json({ error: "INVALID_LOYALTY_UPDATE" });
  }
  await pool.query(`
    INSERT INTO loyalty_accounts (account_id,earn_minor,burn_minor)
    VALUES ($1,$2,$3)
    ON CONFLICT (account_id) DO UPDATE SET
      earn_minor=loyalty_accounts.earn_minor+EXCLUDED.earn_minor,
      burn_minor=loyalty_accounts.burn_minor+EXCLUDED.burn_minor
  `, [accountId, earnMinor, burnMinor]);
  const row = await pool.query(
    "SELECT * FROM loyalty_accounts WHERE account_id=$1",
    [accountId]
  );
  const account = row.rows[0];
  res.json({
    accountId,
    balanceMinor: loyaltyBalance({
      earnMinor: account.earn_minor,
      burnMinor: account.burn_minor
    }),
    negativePolicy: account.last_negative_policy
  });
});

app.post("/read-model/rebuild", async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await rebuildTotals(client);
    await client.query("COMMIT");
  } finally {
    client.release();
  }
  const totals = await pool.query(`
    SELECT store_id,business_date,total_minor,adjustment_minor,closed
    FROM store_day_totals
    ORDER BY store_id,business_date
  `);
  const hash = crypto.createHash("sha256")
    .update(JSON.stringify(totals.rows)).digest("hex");
  await pool.query(`
    INSERT INTO ledger_snapshots
      (snapshot_id,event_count,totals_sha256,totals)
    SELECT $1,$2,$3,$4::jsonb
    ON CONFLICT (snapshot_id) DO UPDATE SET
      event_count=EXCLUDED.event_count,
      totals_sha256=EXCLUDED.totals_sha256,
      totals=EXCLUDED.totals
  `, [`snapshot-${Date.now()}`,
    (await pool.query("SELECT COUNT(*) count FROM ledger_events")).rows[0].count,
    hash, JSON.stringify(totals.rows)]);
  res.json({ sha256: hash, rows: totals.rows.length });
});

app.use(express.static("public"));

app.use((error, _req, res, _next) => {
  console.error(error);
  res.status(500).json({ error: "INTERNAL_ERROR" });
});

const port = Number(process.env.PORT || 3000);
app.listen(port, () => console.log(`POS ledger listening on ${port}`));
