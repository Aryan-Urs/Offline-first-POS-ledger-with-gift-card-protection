"use strict";

const express = require("express");
const crypto = require("crypto");
const { Pool, types } = require("pg");
const {
  createCardStateHash,
  hmacState,
  businessDate,
  loyaltyBalance,
  spreadMinor,
  worstOfflineOverspend
} = require("./core");
const {
  createAllowanceKeyPair,
  signAllowance,
  verifyAllowance
} = require("../shared/allowance-signature");

const app = express();
app.use(express.json({ limit: "10mb" }));
types.setTypeParser(1082, (value) => value);

const pool = new Pool({
  connectionString: process.env.DATABASE_URL ||
    "postgres://pos:pos@localhost:5432/pos"
});
const secret = process.env.LEDGER_SIGNING_SECRET || "change-me-for-demo";
const allowanceKeys = createAllowanceKeyPair(secret);

function addDays(dateString, days) {
  const date = new Date(`${dateString}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function dateOnly(value) {
  return value instanceof Date
    ? value.toISOString().slice(0, 10)
    : String(value).slice(0, 10);
}

function isBusinessDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function canonicalJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

async function lockStoreDay(client, storeId, date) {
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))",
    [storeId, date]
  );
}

function allowanceSignature(row) {
  return signAllowance(allowanceKeys.privateKey, allowanceKeys.keyId, {
    allowanceId: row.allowance_id,
    cardId: row.card_id,
    storeId: row.store_id,
    assignedMinor: Number(row.assigned_minor),
    expiresAt: new Date(row.expires_at).toISOString()
  });
}

function isValidAllowanceSignature(signature, row) {
  return row.signing_key_id === allowanceKeys.keyId &&
    verifyAllowance(allowanceKeys.publicKey, row.signing_key_id, signature, {
      allowanceId: row.allowance_id,
      cardId: row.card_id,
      storeId: row.store_id,
      assignedMinor: Number(row.assigned_minor),
      expiresAt: new Date(row.expires_at).toISOString()
    });
}

async function offlineReservation(client, cardId, excludedAllowanceId = null) {
  const result = await client.query(`
    SELECT
      COALESCE((
        SELECT SUM(GREATEST(assigned_minor-used_minor,0))
        FROM offline_allowances
        WHERE card_id=$1 AND revoked=false AND expires_at>now()
          AND ($2::text IS NULL OR allowance_id IS DISTINCT FROM $2)
      ),0)
      +
      COALESCE((
        SELECT SUM(amount_minor)
        FROM gift_card_redemptions
        WHERE card_id=$1 AND online=false AND settled=false
          AND ($2::text IS NULL OR allowance_id IS DISTINCT FROM $2)
      ),0) AS reserved_minor
  `, [cardId, excludedAllowanceId]);
  return BigInt(result.rows[0].reserved_minor);
}

async function recordOfflineRedemption(client, redemption) {
  const card = await client.query(
    "SELECT card_id FROM gift_cards WHERE card_id=$1 FOR UPDATE",
    [redemption.cardId]
  );
  if (!card.rowCount) {
    throw Object.assign(new Error("CARD_NOT_FOUND"), { status: 404 });
  }
  const previous = await client.query(`
    SELECT card_id,allowance_id,store_id,terminal_id,amount_minor,signature,online
    FROM gift_card_redemptions WHERE event_id=$1
  `, [redemption.eventId]);
  if (previous.rowCount) {
    const row = previous.rows[0];
    if (row.online || row.card_id !== redemption.cardId ||
        row.allowance_id !== redemption.allowanceId ||
        row.store_id !== redemption.storeId ||
        row.terminal_id !== redemption.terminalId ||
        Number(row.amount_minor) !== redemption.amountMinor ||
        row.signature !== redemption.signature) {
      throw Object.assign(new Error("REDEMPTION_ID_CONFLICT"), { status: 409 });
    }
    return { duplicate: true, remaining: null };
  }
  const allowance = await client.query(`
    SELECT * FROM offline_allowances
    WHERE allowance_id=$1 AND card_id=$2 AND store_id=$3
    FOR UPDATE
  `, [redemption.allowanceId, redemption.cardId, redemption.storeId]);
  if (!allowance.rowCount || allowance.rows[0].revoked) {
    throw Object.assign(new Error("INVALID_ALLOWANCE"), { status: 409 });
  }
  const row = allowance.rows[0];
  if (!isValidAllowanceSignature(redemption.signature, row)) {
    throw Object.assign(new Error("INVALID_ALLOWANCE_SIGNATURE"), { status: 409 });
  }
  if (Number(row.used_minor) + redemption.amountMinor >
        Number(row.assigned_minor) ||
      new Date(row.expires_at) < new Date()) {
    throw Object.assign(new Error("OFFLINE_LIMIT_EXCEEDED"), { status: 409 });
  }
  await client.query(
    "UPDATE offline_allowances SET used_minor=used_minor+$1 WHERE allowance_id=$2",
    [redemption.amountMinor, redemption.allowanceId]
  );
  await client.query(`
    INSERT INTO gift_card_redemptions
      (event_id,card_id,allowance_id,store_id,terminal_id,amount_minor,online,signature,settled)
    VALUES ($1,$2,$3,$4,$5,$6,false,$7,false)
  `, [redemption.eventId, redemption.cardId, redemption.allowanceId,
    redemption.storeId, redemption.terminalId, redemption.amountMinor,
    redemption.signature]);
  return {
    duplicate: false,
    remaining: Number(row.assigned_minor) - Number(row.used_minor) -
      redemption.amountMinor
  };
}

async function rebuildTotals(client) {
  await client.query("LOCK TABLE ledger_events IN SHARE MODE");
  const closedResult = await client.query(
    "SELECT store_id,business_date FROM store_day_totals WHERE closed=true"
  );
  const closed = new Map();
  for (const row of closedResult.rows) {
    closed.set(`${row.store_id}|${dateOnly(row.business_date)}`, true);
  }
  const closeEvents = await client.query(`
    SELECT store_id,payload FROM ledger_events
    WHERE event_type='business_day_close'
  `);
  for (const row of closeEvents.rows) {
    if (row.payload.businessDate) {
      closed.set(`${row.store_id}|${row.payload.businessDate}`, true);
    }
  }

  await client.query("TRUNCATE store_day_totals");
  await client.query("DELETE FROM reference_states");
  await client.query("DELETE FROM pending_actions");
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
    let date = originalDate;
    while (closed.has(`${storeId}|${date}`)) date = addDays(date, 1);
    return date;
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
      if (sales.has(saleId)) continue;
      const waiting = pending.get(pendingKey(saleId));
      const returnedMinor = waiting?.void
        ? 0
        : (waiting?.returns || []).reduce((sum, action) => sum + action.amount, 0);
      if (returnedMinor > payload.amountMinor) {
        throw new Error("RETURNS_EXCEED_SALE_AMOUNT");
      }
      const sale = {
        storeId: row.store_id,
        date: originalDate,
        amount: payload.amountMinor,
        voided: Boolean(waiting?.void),
        returnedMinor
      };
      sales.set(saleId, sale);
      if (!waiting?.void) add(row.store_id, originalDate, payload.amountMinor);
      if (!waiting?.void) {
        for (const returnEvent of waiting?.returns || []) {
          add(returnEvent.storeId, returnEvent.originalDate, -returnEvent.amount);
        }
      }
      pending.delete(pendingKey(saleId));
    } else if (row.event_type === "return") {
      const sale = sales.get(payload.saleId);
      if (!sale) {
        const waiting = pending.get(pendingKey(payload.saleId)) || { returns: [], void: null };
        waiting.returns.push({
          eventId: row.event_id,
          storeId: row.store_id,
          originalDate,
          amount: payload.amountMinor
        });
        pending.set(pendingKey(payload.saleId), waiting);
      } else {
        if (!sale.voided) {
          if (sale.returnedMinor + payload.amountMinor > sale.amount) {
            throw new Error("RETURNS_EXCEED_SALE_AMOUNT");
          }
          sale.returnedMinor += payload.amountMinor;
          add(row.store_id, originalDate, -payload.amountMinor);
        }
      }
    } else if (row.event_type === "void") {
      const sale = sales.get(payload.saleId);
      if (!sale) {
        const waiting = pending.get(pendingKey(payload.saleId)) || { returns: [], void: null };
        waiting.void = {
          eventId: row.event_id,
          storeId: row.store_id,
          originalDate
        };
        pending.set(pendingKey(payload.saleId), waiting);
      } else {
        if (!sale.voided) {
          sale.voided = true;
          add(sale.storeId, sale.date, -(sale.amount - sale.returnedMinor));
        }
      }
    }
  }

  const referenceRows = [...sales].map(([saleId, sale]) => [
    saleId, sale.storeId, sale.date, sale.amount, sale.voided, sale.returnedMinor
  ]);
  for (let start = 0; start < referenceRows.length; start += 1000) {
    const batch = referenceRows.slice(start, start + 1000);
    const values = [];
    const tuples = batch.map((row, index) => {
      const offset = index * 6;
      values.push(...row);
      return `($${offset + 1},$${offset + 2},$${offset + 3},'sale',$${offset + 4},$${offset + 5},$${offset + 6})`;
    });
    await client.query(`
      INSERT INTO reference_states
        (reference_id,store_id,business_date,event_type,amount_minor,voided,returned_minor)
      VALUES ${tuples.join(",")}
    `, values);
  }
  const pendingRows = [];
  for (const [key, actions] of pending) {
    const saleId = key.slice("sale:".length);
    for (const action of actions.returns || []) {
      pendingRows.push([
        action.eventId, "return", saleId, action.storeId,
        action.originalDate, action.amount
      ]);
    }
    if (actions.void) {
      pendingRows.push([
        actions.void.eventId, "void", saleId, actions.void.storeId,
        actions.void.originalDate, 0
      ]);
    }
  }
  for (let start = 0; start < pendingRows.length; start += 1000) {
    const batch = pendingRows.slice(start, start + 1000);
    const values = [];
    const tuples = batch.map((row, index) => {
      const offset = index * 6;
      values.push(...row);
      return `($${offset + 1},$${offset + 2},$${offset + 3},$${offset + 4},$${offset + 5},$${offset + 6})`;
    });
    await client.query(`
      INSERT INTO pending_actions
        (event_id,reference_type,reference_id,store_id,business_date,amount_minor)
      VALUES ${tuples.join(",")}
    `, values);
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

async function applyEventProjection(client, event, payload) {
  const originalDate = payload.businessDate || businessDate(event.occurredAt);
  async function addTotal(amount, storeId = event.storeId, date = originalDate) {
    let targetDate = date;
    await lockStoreDay(client, storeId, targetDate);
    let closedResult = await client.query(`
      SELECT closed FROM store_day_totals
      WHERE store_id=$1 AND business_date=$2
    `, [storeId, targetDate]);
    while (closedResult.rowCount && closedResult.rows[0].closed) {
      targetDate = addDays(targetDate, 1);
      await lockStoreDay(client, storeId, targetDate);
      closedResult = await client.query(`
        SELECT closed FROM store_day_totals
        WHERE store_id=$1 AND business_date=$2
      `, [storeId, targetDate]);
    }
    const adjustment = targetDate !== date;
    await client.query(`
      INSERT INTO store_day_totals
        (store_id,business_date,total_minor,adjustment_minor,closed)
      VALUES ($1,$2,$3,$4,false)
      ON CONFLICT (store_id,business_date) DO UPDATE SET
        total_minor=store_day_totals.total_minor+EXCLUDED.total_minor,
        adjustment_minor=store_day_totals.adjustment_minor+EXCLUDED.adjustment_minor
    `, [storeId, targetDate,
      adjustment ? 0 : amount,
      adjustment ? amount : 0]);
  }

  if (event.type === "sale") {
    const saleId = payload.saleId || event.eventId;
    const inserted = await client.query(`
      INSERT INTO reference_states
        (reference_id,store_id,business_date,event_type,amount_minor,voided)
      VALUES ($1,$2,$3,'sale',$4,false)
      ON CONFLICT (reference_id) DO NOTHING
      RETURNING reference_id
    `, [saleId, event.storeId, originalDate, payload.amountMinor]);
    if (!inserted.rowCount) {
      throw Object.assign(new Error("SALE_REFERENCE_CONFLICT"), { status: 409 });
    }
    const pending = await client.query(`
      SELECT event_id,reference_type,store_id,business_date,amount_minor
      FROM pending_actions
      WHERE reference_type IN ('return','void') AND reference_id=$1
      ORDER BY event_id
      FOR UPDATE
    `, [saleId]);
    const hasPendingVoid = pending.rows.some((action) => action.reference_type === "void");
    if (hasPendingVoid) {
      await client.query(
        "UPDATE reference_states SET voided=true WHERE reference_id=$1",
        [saleId]
      );
    } else {
      const returnedMinor = pending.rows
        .filter((action) => action.reference_type === "return")
        .reduce((sum, action) => sum + Number(action.amount_minor), 0);
      if (returnedMinor > Number(payload.amountMinor)) {
        throw Object.assign(new Error("RETURNS_EXCEED_SALE_AMOUNT"), { status: 409 });
      }
      if (returnedMinor) {
        await client.query(
          "UPDATE reference_states SET returned_minor=$1 WHERE reference_id=$2",
          [returnedMinor, saleId]
        );
      }
      await addTotal(payload.amountMinor, event.storeId, originalDate);
      for (const action of pending.rows) {
        if (action.reference_type === "return") {
          await addTotal(-Number(action.amount_minor), action.store_id,
            dateOnly(action.business_date));
        }
      }
    }
    if (pending.rowCount) {
      await client.query("DELETE FROM pending_actions WHERE reference_id=$1", [saleId]);
    }
  } else if (event.type === "return") {
    const sale = await client.query(
      "SELECT * FROM reference_states WHERE reference_id=$1 FOR UPDATE",
      [payload.saleId]
    );
    if (!sale.rowCount) {
      await client.query(`
        INSERT INTO pending_actions
          (event_id,reference_type,reference_id,store_id,business_date,amount_minor)
        VALUES ($1,'return',$2,$3,$4,$5)
        ON CONFLICT (event_id) DO NOTHING
      `, [event.eventId, payload.saleId, event.storeId, originalDate,
        payload.amountMinor]);
    } else if (!sale.rows[0].voided) {
      const returnedMinor = Number(sale.rows[0].returned_minor);
      if (returnedMinor + payload.amountMinor >
          Number(sale.rows[0].amount_minor)) {
        throw Object.assign(new Error("RETURNS_EXCEED_SALE_AMOUNT"), { status: 409 });
      }
      await client.query(
        "UPDATE reference_states SET returned_minor=returned_minor+$1 WHERE reference_id=$2",
        [payload.amountMinor, payload.saleId]
      );
      await addTotal(-payload.amountMinor);
    }
  } else if (event.type === "void") {
    const sale = await client.query(
      "SELECT * FROM reference_states WHERE reference_id=$1 FOR UPDATE",
      [payload.saleId]
    );
    if (!sale.rowCount) {
      await client.query(`
        INSERT INTO pending_actions
          (event_id,reference_type,reference_id,store_id,business_date,amount_minor)
        VALUES ($1,'void',$2,$3,$4,$5)
        ON CONFLICT (event_id) DO NOTHING
      `, [event.eventId, payload.saleId, event.storeId, originalDate,
        payload.amountMinor || 0]);
    } else if (!sale.rows[0].voided) {
      await client.query(
        "UPDATE reference_states SET voided=true WHERE reference_id=$1",
        [payload.saleId]
      );
      const remainingSaleAmount =
        Number(sale.rows[0].amount_minor) - Number(sale.rows[0].returned_minor);
      await addTotal(-remainingSaleAmount,
        sale.rows[0].store_id,
        dateOnly(sale.rows[0].business_date));
    }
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
  if (typeof cardId !== "string" || !cardId ||
      !Number.isSafeInteger(balanceMinor) || balanceMinor < 0 ||
      !["lease", "per-card", "mixed"].includes(offlineMode) ||
      !Number.isSafeInteger(perCardLimitMinor) || perCardLimitMinor < 0 ||
      !Number.isSafeInteger(hardOverspendLimitMinor) ||
      hardOverspendLimitMinor < 0) {
    return res.status(400).json({ error: "INVALID_CARD" });
  }
  const hash = createCardStateHash(secret, cardId, balanceMinor, 0);
  const result = await pool.query(`
    INSERT INTO gift_cards
      (card_id,balance_minor,version,balance_hash,offline_mode,
       per_card_limit_minor,hard_overspend_limit_minor)
    VALUES ($1,$2,0,$3,$4,$5,$6)
    ON CONFLICT (card_id) DO NOTHING
    RETURNING card_id
  `, [cardId, balanceMinor, hash, offlineMode,
    perCardLimitMinor, hardOverspendLimitMinor]);
  if (!result.rowCount) {
    return res.status(409).json({ error: "CARD_ALREADY_EXISTS" });
  }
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
      `SELECT card_id,store_id,terminal_id,amount_minor,online
       FROM gift_card_redemptions WHERE event_id=$1`,
      [eventId]
    );
    if (duplicate.rowCount) {
      await client.query("ROLLBACK");
      const previous = duplicate.rows[0];
      if (!previous.online || previous.card_id !== cardId ||
          previous.store_id !== (storeId || "") ||
          previous.terminal_id !== (terminalId || "") ||
          Number(previous.amount_minor) !== amountMinor) {
        return res.status(409).json({ error: "REDEMPTION_ID_CONFLICT" });
      }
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
    const duplicateAfterLock = await client.query(
      `SELECT card_id,store_id,terminal_id,amount_minor,online
       FROM gift_card_redemptions WHERE event_id=$1`,
      [eventId]
    );
    if (duplicateAfterLock.rowCount) {
      await client.query("ROLLBACK");
      const previous = duplicateAfterLock.rows[0];
      if (!previous.online || previous.card_id !== cardId ||
          previous.store_id !== (storeId || "") ||
          previous.terminal_id !== (terminalId || "") ||
          Number(previous.amount_minor) !== amountMinor) {
        return res.status(409).json({ error: "REDEMPTION_ID_CONFLICT" });
      }
      return res.status(200).json({ status: "duplicate", eventId });
    }
    const expectedHash = createCardStateHash(secret, cardId,
      Number(row.balance_minor), Number(row.version));
    if (balanceHash && balanceHash !== expectedHash) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "STALE_CARD_STATE" });
    }
    if (row.balance_minor < amountMinor) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "INSUFFICIENT_FUNDS" });
    }
    const reserved = await offlineReservation(client, cardId);
    if (reserved + BigInt(amountMinor) >
        BigInt(row.balance_minor) + BigInt(row.hard_overspend_limit_minor)) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "OFFLINE_RESERVATION_LIMIT" });
    }

    const newBalance = Number(row.balance_minor) - amountMinor;
    const newVersion = Number(row.version) + 1;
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

app.get("/gift-cards/allowances/verification-key", (_req, res) => {
  res.json({
    algorithm: "Ed25519",
    keyId: allowanceKeys.keyId,
    publicKey: allowanceKeys.publicKey
  });
});

app.post("/gift-cards/allowances", async (req, res) => {
  const { allowanceId, cardId, storeId, assignedMinor, expiresAt } = req.body;
  const expiry = new Date(expiresAt);
  if (!allowanceId || !cardId || !storeId ||
      !Number.isSafeInteger(assignedMinor) || assignedMinor <= 0 ||
      Number.isNaN(expiry.getTime()) || expiry <= new Date()) {
    return res.status(400).json({ error: "INVALID_ALLOWANCE" });
  }
  if (expiry.getTime() > Date.now() + 6 * 60 * 60 * 1000) {
    return res.status(400).json({ error: "ALLOWANCE_EXPIRY_EXCEEDS_SIX_HOURS" });
  }
  const normalizedExpiry = expiry.toISOString();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const card = await client.query(
      "SELECT * FROM gift_cards WHERE card_id=$1 FOR UPDATE",
      [cardId]
    );
    if (!card.rowCount) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "CARD_NOT_FOUND" });
    }
    const cardRow = card.rows[0];
    if (cardRow.offline_mode !== "lease" &&
        Number(cardRow.per_card_limit_minor) > 0 &&
        assignedMinor > Number(cardRow.per_card_limit_minor)) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "PER_CARD_LIMIT_EXCEEDED" });
    }
    const reserved = await offlineReservation(client, cardId, allowanceId);
    if (reserved + BigInt(assignedMinor) >
        BigInt(cardRow.balance_minor) + BigInt(cardRow.hard_overspend_limit_minor)) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "HARD_OVERSPEND_LIMIT_EXCEEDED" });
    }
    const result = await client.query(`
      INSERT INTO offline_allowances
        (allowance_id,card_id,store_id,assigned_minor,expires_at,signing_key_id)
      VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (allowance_id) DO NOTHING
      RETURNING allowance_id,card_id,store_id,assigned_minor,expires_at,
                signing_key_id
    `, [allowanceId, cardId, storeId, assignedMinor, normalizedExpiry,
      allowanceKeys.keyId]);
    if (!result.rowCount) {
      const existing = await client.query(
        "SELECT * FROM offline_allowances WHERE allowance_id=$1",
        [allowanceId]
      );
      const existingRow = existing.rows[0];
      if (existingRow.card_id !== cardId || existingRow.store_id !== storeId ||
          Number(existingRow.assigned_minor) !== assignedMinor ||
          new Date(existingRow.expires_at).getTime() !== expiry.getTime()) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "ALLOWANCE_ID_CONFLICT" });
      }
      if (existingRow.signing_key_id !== allowanceKeys.keyId) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "ALLOWANCE_REISSUE_REQUIRED" });
      }
      await client.query("COMMIT");
      return res.status(200).json({
        allowanceId, cardId, storeId, assignedMinor,
        expiresAt: new Date(existingRow.expires_at).toISOString(),
        keyId: allowanceKeys.keyId,
        signature: allowanceSignature(existingRow)
      });
    }
    const row = result.rows[0];
    await client.query("COMMIT");
    res.status(201).json({
      allowanceId, cardId, storeId, assignedMinor,
      expiresAt: new Date(row.expires_at).toISOString(),
      keyId: allowanceKeys.keyId,
      signature: allowanceSignature(row)
    });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});

app.post("/gift-cards/redeem-offline", async (req, res) => {
  const { eventId, allowanceId, cardId, storeId, terminalId,
    amountMinor, signature } = req.body;
  if (!eventId || !allowanceId || !cardId || !storeId || !terminalId ||
      !Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
    return res.status(400).json({ error: "INVALID_OFFLINE_REDEMPTION" });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const duplicate = await client.query(
      `SELECT card_id,allowance_id,store_id,terminal_id,amount_minor,signature
       FROM gift_card_redemptions WHERE event_id=$1`,
      [eventId]
    );
    if (duplicate.rowCount) {
      await client.query("ROLLBACK");
      const previous = duplicate.rows[0];
      if (previous.card_id !== cardId || previous.allowance_id !== allowanceId ||
          previous.store_id !== storeId ||
          previous.terminal_id !== (terminalId || "") ||
          Number(previous.amount_minor) !== amountMinor ||
          previous.signature !== signature) {
        return res.status(409).json({ error: "REDEMPTION_ID_CONFLICT" });
      }
      return res.status(200).json({ status: "duplicate", eventId });
    }
    const recorded = await recordOfflineRedemption(client, {
      eventId, allowanceId, cardId, storeId, terminalId, amountMinor, signature
    });
    await client.query("COMMIT");
    return res.status(recorded.duplicate ? 200 : 201).json({
      status: recorded.duplicate ? "duplicate" : "approved",
      eventId,
      remaining: recorded.remaining
    });
  } catch (error) {
    await client.query("ROLLBACK");
    if (error.status) return res.status(error.status).json({ error: error.message });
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
      WHERE card_id=$1 AND online=false AND settled=false
    `, [cardId]);
    const row = card.rows[0];
    if (Number(unsettled.rows[0].count) === 0) {
      await client.query("COMMIT");
      return res.json({
        cardId,
        reconciledMinor: 0,
        overspendMinor: 0,
        flagged: row.flagged,
        unsettledOfflineEvents: 0
      });
    }
    const total = Number(sum.rows[0].total);
    const overspend = Math.max(0, total - row.balance_minor);
    const beyondLimit = overspend > row.hard_overspend_limit_minor;
    const remaining = Math.max(Number(row.balance_minor) - total, 0);
    const newVersion = Number(row.version) + 1;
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
      "UPDATE gift_card_redemptions SET settled=true WHERE card_id=$1 AND online=false AND settled=false",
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
  if (!Array.isArray(events) || events.length === 0 || events.length > 1000) {
    return res.status(400).json({ error: "INVALID_BATCH" });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    let accepted = 0;
    let duplicates = 0;
    for (const event of events) {
      if (!event || typeof event !== "object" || Array.isArray(event)) {
        throw Object.assign(new Error("INVALID_EVENT"), { status: 400 });
      }
      const payload = event && event.payload && typeof event.payload === "object" &&
        !Array.isArray(event.payload) ? event.payload : {};
      if (typeof event.eventId !== "string" || !event.eventId ||
          typeof event.terminalId !== "string" || !event.terminalId ||
          typeof event.storeId !== "string" || !event.storeId ||
          !["sale", "return", "void", "loyalty_earn", "loyalty_burn",
            "giftcard_redeem"].includes(event.type) ||
          !Number.isSafeInteger(event.terminalSequence) || event.terminalSequence < 0 ||
          typeof event.occurredAt !== "string" ||
          Number.isNaN(Date.parse(event.occurredAt)) ||
          (payload.businessDate !== undefined &&
            !isBusinessDate(payload.businessDate)) ||
          (["sale", "return"].includes(event.type) &&
            (!Number.isSafeInteger(payload.amountMinor) || payload.amountMinor <= 0)) ||
          (["return", "void"].includes(event.type) && !payload.saleId) ||
          (event.type === "giftcard_redeem" &&
            (typeof payload.cardId !== "string" ||
              !Number.isSafeInteger(payload.amountMinor) ||
              payload.amountMinor <= 0 ||
              typeof payload.online !== "boolean" ||
              (payload.online === false &&
                (!payload.allowanceId ||
                  typeof (payload.signature || event.signature) !== "string"))))) {
        throw Object.assign(new Error("INVALID_EVENT"), { status: 400 });
      }
      const payloadHash = crypto.createHash("sha256")
        .update(canonicalJson(payload)).digest("hex");
      const inserted = await client.query(`
        INSERT INTO ledger_events
          (event_id,terminal_id,store_id,event_type,occurred_at,
           terminal_sequence,payload,payload_hash,signature)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
        ON CONFLICT (event_id) DO NOTHING
      `, [event.eventId, event.terminalId, event.storeId, event.type,
        event.occurredAt, event.terminalSequence, payload,
        payloadHash, event.signature || null]);
      if (!inserted.rowCount) {
        const existing = await client.query(`
          SELECT terminal_id,store_id,event_type,occurred_at,
                 terminal_sequence,payload
          FROM ledger_events WHERE event_id=$1
        `, [event.eventId]);
        const previous = existing.rows[0];
        if (canonicalJson(previous.payload) !== canonicalJson(payload) ||
            previous.terminal_id !== event.terminalId ||
            previous.store_id !== event.storeId ||
            previous.event_type !== event.type ||
            new Date(previous.occurred_at).getTime() !== Date.parse(event.occurredAt) ||
            Number(previous.terminal_sequence) !== event.terminalSequence) {
          throw Object.assign(new Error("EVENT_ID_CONFLICT"), { status: 409 });
        }
        duplicates += 1;
      }
      else {
        accepted += 1;
        await applyEventProjection(client, {
          eventId: event.eventId,
          storeId: event.storeId,
          occurredAt: event.occurredAt,
          type: event.type
        }, payload);
        if (event.type === "loyalty_earn" || event.type === "loyalty_burn") {
          const accountId = payload.accountId;
          const points = payload.pointsMinor ?? payload.amountMinor;
          if (!accountId || !Number.isSafeInteger(points) || points < 0) {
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
          const cardId = payload.cardId;
          const amount = payload.amountMinor;
          if (payload.online === false) {
            await recordOfflineRedemption(client, {
              eventId: event.eventId,
              allowanceId: payload.allowanceId,
              cardId,
              storeId: event.storeId,
              terminalId: event.terminalId,
              amountMinor: amount,
              signature: payload.signature || event.signature
            });
          } else {
            const card = await client.query(
              "SELECT * FROM gift_cards WHERE card_id=$1 FOR UPDATE",
              [cardId]
            );
            if (!card.rowCount) {
              throw Object.assign(new Error("CARD_NOT_FOUND"), { status: 404 });
            }
            const previous = await client.query(`
              SELECT card_id,store_id,terminal_id,amount_minor,online
              FROM gift_card_redemptions WHERE event_id=$1
            `, [event.eventId]);
            if (previous.rowCount) {
              const prior = previous.rows[0];
              if (!prior.online || prior.card_id !== cardId ||
                  prior.store_id !== event.storeId ||
                  prior.terminal_id !== event.terminalId ||
                  Number(prior.amount_minor) !== amount) {
                throw Object.assign(new Error("REDEMPTION_ID_CONFLICT"), { status: 409 });
              }
            } else {
              const row = card.rows[0];
              if (Number(row.balance_minor) < amount) {
                throw Object.assign(new Error("INSUFFICIENT_FUNDS"), { status: 409 });
              }
              const reserved = await offlineReservation(client, cardId);
              if (reserved + BigInt(amount) >
                  BigInt(row.balance_minor) +
                    BigInt(row.hard_overspend_limit_minor)) {
                throw Object.assign(new Error("OFFLINE_RESERVATION_LIMIT"),
                  { status: 409 });
              }
              const remaining = Number(row.balance_minor) - amount;
              const version = Number(row.version) + 1;
              const hash = createCardStateHash(secret, cardId, remaining, version);
              await client.query(`
                UPDATE gift_cards
                SET balance_minor=$1,version=$2,balance_hash=$3
                WHERE card_id=$4
              `, [remaining, version, hash, cardId]);
              await client.query(`
                INSERT INTO gift_card_redemptions
                  (event_id,card_id,store_id,terminal_id,amount_minor,online,signature,settled)
                VALUES ($1,$2,$3,$4,$5,true,$6,true)
              `, [event.eventId, cardId, event.storeId, event.terminalId,
                amount, event.signature || null]);
            }
          }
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
  if (!storeId || !isBusinessDate(businessDate)) {
    return res.status(400).json({ error: "INVALID_BUSINESS_DAY" });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockStoreDay(client, storeId, businessDate);
    const closeEventId = `close-${crypto.createHash("sha256")
      .update(`${storeId}|${businessDate}`).digest("hex")}`;
    const closePayload = { businessDate };
    const closePayloadHash = crypto.createHash("sha256")
      .update(JSON.stringify(closePayload)).digest("hex");
    await client.query(`
      INSERT INTO ledger_events
        (event_id,terminal_id,store_id,event_type,occurred_at,
         terminal_sequence,payload,payload_hash,signature,processed_at)
      VALUES ($1,'system',$2,'business_day_close',$3,0,$4,$5,$6,now())
      ON CONFLICT (event_id) DO NOTHING
    `, [closeEventId, storeId, `${businessDate}T02:00:00Z`,
      closePayload, closePayloadHash, hmacState(secret, closePayload)]);
    await client.query(`
      INSERT INTO store_day_totals
        (store_id,business_date,total_minor,adjustment_minor,closed)
      VALUES ($1,$2,0,0,true)
      ON CONFLICT (store_id,business_date) DO UPDATE SET closed=true
    `, [storeId, businessDate]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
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
async function ensureRuntimeSchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS pending_actions (
      event_id text PRIMARY KEY,
      reference_type text NOT NULL,
      reference_id text NOT NULL,
      store_id text NOT NULL,
      business_date date NOT NULL,
      amount_minor bigint NOT NULL
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS reference_states (
      reference_id text PRIMARY KEY,
      store_id text NOT NULL,
      business_date date NOT NULL,
      event_type text NOT NULL,
      amount_minor bigint NOT NULL,
      voided boolean NOT NULL DEFAULT false
    )
  `);
  await pool.query(`
    ALTER TABLE reference_states
      ADD COLUMN IF NOT EXISTS returned_minor bigint NOT NULL DEFAULT 0
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS pending_actions_reference
      ON pending_actions(reference_type, reference_id)
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS ledger_events_store_day
      ON ledger_events(store_id, occurred_at)
  `);
  await pool.query(`
    ALTER TABLE gift_card_redemptions
      ADD COLUMN IF NOT EXISTS allowance_id text
      REFERENCES offline_allowances(allowance_id)
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS gift_card_redemptions_allowance
      ON gift_card_redemptions(allowance_id)
  `);
  await pool.query(`
    ALTER TABLE offline_allowances
      ADD COLUMN IF NOT EXISTS signing_key_id text
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS offline_allowances_card_expiry
      ON offline_allowances(card_id,expires_at) WHERE revoked=false
  `);
}

ensureRuntimeSchema()
  .then(() => app.listen(port, () => console.log(`POS ledger listening on ${port}`)))
  .catch((error) => {
    console.error("Database startup failed:", error);
    process.exit(1);
  });
