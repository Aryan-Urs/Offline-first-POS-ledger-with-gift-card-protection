"use strict";

const assert = require("node:assert/strict");

async function jsonFetch(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { "content-type": "application/json", ...(options.headers || {}) }
  });
  const body = await response.json();
  return { status: response.status, body };
}

function event(eventId, storeId, type, saleId, amountMinor, date) {
  return {
    eventId,
    terminalId: `terminal-${eventId}`,
    storeId,
    type,
    occurredAt: `${date}T12:00:00Z`,
    terminalSequence: 1,
    payload: {
      saleId,
      amountMinor,
      businessDate: date
    }
  };
}

function businessDateAt(timestamp) {
  const date = new Date(timestamp);
  if (date.getUTCHours() < 2) date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

function nextDate(dateString) {
  const date = new Date(`${dateString}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

async function main() {
  const base = process.env.API_URL || "http://localhost:3000";
  const stamp = Date.now();
  const storePrefix = `integration-${stamp}`;
  const day = "2026-11-27";

  const health = await jsonFetch(`${base}/health`);
  assert.equal(health.status, 200);
  assert.equal(health.body.ok, true);

  const orphanReturnStore = `${storePrefix}-return`;
  const orphanReturn = await jsonFetch(`${base}/events/batch`, {
    method: "POST",
    body: JSON.stringify({
      events: [event(`return-${stamp}`, orphanReturnStore, "return",
        `sale-${stamp}`, 200, day)]
    })
  });
  assert.equal(orphanReturn.status, 202);
  const laterSale = await jsonFetch(`${base}/events/batch`, {
    method: "POST",
    body: JSON.stringify({
      events: [event(`sale-${stamp}`, orphanReturnStore, "sale",
        `sale-${stamp}`, 1000, day)]
    })
  });
  assert.equal(laterSale.status, 202);

  const voidStore = `${storePrefix}-void`;
  const orphanVoid = await jsonFetch(`${base}/events/batch`, {
    method: "POST",
    body: JSON.stringify({
      events: [event(`void-${stamp}`, voidStore, "void",
        `voided-sale-${stamp}`, undefined, day)]
    })
  });
  assert.equal(orphanVoid.status, 202);
  const laterVoidedSale = await jsonFetch(`${base}/events/batch`, {
    method: "POST",
    body: JSON.stringify({
      events: [event(`voided-sale-event-${stamp}`, voidStore, "sale",
        `voided-sale-${stamp}`, 700, day)]
    })
  });
  assert.equal(laterVoidedSale.status, 202);

  const partialReturnStore = `${storePrefix}-partial`;
  const saleWithReturn = await jsonFetch(`${base}/events/batch`, {
    method: "POST",
    body: JSON.stringify({
      events: [
        event(`partial-sale-${stamp}`, partialReturnStore, "sale",
          `partial-reference-${stamp}`, 1000, day),
        event(`partial-return-${stamp}`, partialReturnStore, "return",
          `partial-reference-${stamp}`, 200, day)
      ]
    })
  });
  assert.equal(saleWithReturn.status, 202);
  const voidAfterReturn = await jsonFetch(`${base}/events/batch`, {
    method: "POST",
    body: JSON.stringify({
      events: [event(`partial-void-${stamp}`, partialReturnStore, "void",
        `partial-reference-${stamp}`, undefined, day)]
    })
  });
  assert.equal(voidAfterReturn.status, 202);

  const overReturnStore = `${storePrefix}-overreturn`;
  const baseSale = await jsonFetch(`${base}/events/batch`, {
    method: "POST",
    body: JSON.stringify({
      events: [event(`overreturn-sale-${stamp}`, overReturnStore, "sale",
        `overreturn-reference-${stamp}`, 1000, day)]
    })
  });
  assert.equal(baseSale.status, 202);
  const overReturn = await jsonFetch(`${base}/events/batch`, {
    method: "POST",
    body: JSON.stringify({
      events: [event(`overreturn-event-${stamp}`, overReturnStore, "return",
        `overreturn-reference-${stamp}`, 1001, day)]
    })
  });
  assert.equal(overReturn.status, 409);

  const atomicStore = `${storePrefix}-atomic`;
  const atomicEvent = event(`atomic-${stamp}`, atomicStore, "sale",
    `atomic-sale-${stamp}`, 900, day);
  const invalidBatch = await jsonFetch(`${base}/events/batch`, {
    method: "POST",
    body: JSON.stringify({
      events: [
        atomicEvent,
        event(`invalid-${stamp}`, atomicStore, "sale",
          `invalid-sale-${stamp}`, 0, day)
      ]
    })
  });
  assert.equal(invalidBatch.status, 400);
  const atomicRetry = await jsonFetch(`${base}/events/batch`, {
    method: "POST",
    body: JSON.stringify({ events: [atomicEvent] })
  });
  assert.equal(atomicRetry.status, 202);
  assert.equal(atomicRetry.body.accepted, 1,
    "a failed batch must not leave its earlier events partially applied");
  const reorderedDuplicate = await jsonFetch(`${base}/events/batch`, {
    method: "POST",
    body: JSON.stringify({
      events: [{
        ...atomicEvent,
        payload: {
          businessDate: day,
          amountMinor: 900,
          saleId: `atomic-sale-${stamp}`
        }
      }]
    })
  });
  assert.equal(reorderedDuplicate.status, 202);
  assert.equal(reorderedDuplicate.body.duplicates, 1,
    "JSON property order must not turn a retry into a false conflict");
  const conflictingReplay = await jsonFetch(`${base}/events/batch`, {
    method: "POST",
    body: JSON.stringify({
      events: [{
        ...atomicEvent,
        payload: { ...atomicEvent.payload, amountMinor: 901 }
      }]
    })
  });
  assert.equal(conflictingReplay.status, 409);

  const closeStore = `${storePrefix}-close`;
  const initialSale = await jsonFetch(`${base}/events/batch`, {
    method: "POST",
    body: JSON.stringify({
      events: [event(`initial-${stamp}`, closeStore, "sale",
        `initial-sale-${stamp}`, 1200, day)]
    })
  });
  assert.equal(initialSale.status, 202);
  for (const date of [day, "2026-11-28"]) {
    const closed = await jsonFetch(`${base}/business-days/close`, {
      method: "POST",
      body: JSON.stringify({ storeId: closeStore, businessDate: date })
    });
    assert.equal(closed.status, 200);
  }
  const lateSale = await jsonFetch(`${base}/events/batch`, {
    method: "POST",
    body: JSON.stringify({
      events: [event(`late-${stamp}`, closeStore, "sale",
        `late-sale-${stamp}`, 75, day)]
    })
  });
  assert.equal(lateSale.status, 202);

  const late48Store = `${storePrefix}-late48`;
  const late48At = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
  const late48Date = businessDateAt(late48At);
  const closed48 = await jsonFetch(`${base}/business-days/close`, {
    method: "POST",
    body: JSON.stringify({ storeId: late48Store, businessDate: late48Date })
  });
  assert.equal(closed48.status, 200);
  const late48Event = event(
    `late48-${stamp}`, late48Store, "sale", `late48-sale-${stamp}`, 250, late48Date
  );
  late48Event.occurredAt = late48At;
  const late48Result = await jsonFetch(`${base}/events/batch`, {
    method: "POST",
    body: JSON.stringify({ events: [late48Event] })
  });
  assert.equal(late48Result.status, 202);

  const cardId = `online-card-${stamp}`;
  const card = await jsonFetch(`${base}/gift-cards`, {
    method: "POST",
    body: JSON.stringify({
      cardId,
      balanceMinor: 3000,
      offlineMode: "lease",
      perCardLimitMinor: 500,
      hardOverspendLimitMinor: 2000
    })
  });
  assert.equal(card.status, 201);
  const concurrentOnline = await Promise.all([1, 2].map((number) =>
    jsonFetch(`${base}/gift-cards/redeem-online`, {
      method: "POST",
      body: JSON.stringify({
        eventId: `online-${stamp}-${number}`,
        cardId,
        storeId: `${storePrefix}-online-${number}`,
        terminalId: `terminal-online-${number}`,
        amountMinor: 2000
      })
    })
  ));
  assert.deepEqual(concurrentOnline.map((item) => item.status).sort(), [201, 409]);

  let allowanceCount = 0;
  const offlineWork = [];
  for (let index = 0; index < 40; index++) {
    const offlineCardId = `offline-${stamp}-${index}`;
    const createCard = await jsonFetch(`${base}/gift-cards`, {
      method: "POST",
      body: JSON.stringify({
        cardId: offlineCardId,
        balanceMinor: 3000,
        offlineMode: "mixed",
        perCardLimitMinor: 500,
        hardOverspendLimitMinor: 2000
      })
    });
    assert.equal(createCard.status, 201);
    const storeCount = 2 + (index % 4);
    for (let storeIndex = 0; storeIndex < storeCount; storeIndex++) {
      const storeId = `${storePrefix}-offline-${storeIndex}`;
      const allowanceId = `${offlineCardId}-${storeIndex}`;
      const allowance = await jsonFetch(`${base}/gift-cards/allowances`, {
        method: "POST",
        body: JSON.stringify({
          allowanceId,
          cardId: offlineCardId,
          storeId,
          assignedMinor: 500,
          expiresAt: new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString()
        })
      });
      assert.equal(allowance.status, 201, JSON.stringify(allowance.body));
      allowanceCount += 1;
      offlineWork.push({
        eventId: `offline-redemption-${stamp}-${index}-${storeIndex}`,
        allowanceId,
        cardId: offlineCardId,
        storeId,
        terminalId: `terminal-offline-${index}-${storeIndex}`,
        amountMinor: 500,
        signature: allowance.body.signature
      });
    }
  }

  const offlineResults = await Promise.all(offlineWork.map((redemption) =>
    jsonFetch(`${base}/gift-cards/redeem-offline`, {
      method: "POST",
      body: JSON.stringify(redemption)
    })
  ));
  assert.ok(offlineResults.every((result) =>
    result.status === 201 && result.body.status === "approved"));

  const reconciliation = await Promise.all(
    Array.from({ length: 40 }, (_, index) =>
      jsonFetch(`${base}/gift-cards/reconcile`, {
        method: "POST",
        body: JSON.stringify({ cardId: `offline-${stamp}-${index}` })
      })
    )
  );
  assert.ok(reconciliation.every((result) =>
    result.status === 200 && result.body.overspendMinor === 0 &&
      result.body.flagged === false));

  const raceCardId = `offline-race-${stamp}`;
  const raceCard = await jsonFetch(`${base}/gift-cards`, {
    method: "POST",
    body: JSON.stringify({
      cardId: raceCardId,
      balanceMinor: 300,
      offlineMode: "lease",
      hardOverspendLimitMinor: 200
    })
  });
  assert.equal(raceCard.status, 201);
  const raceAllowance = await jsonFetch(`${base}/gift-cards/allowances`, {
    method: "POST",
    body: JSON.stringify({
      allowanceId: `${raceCardId}-allowance`,
      cardId: raceCardId,
      storeId: `${storePrefix}-offline-race`,
      assignedMinor: 500,
      expiresAt: new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString()
    })
  });
  assert.equal(raceAllowance.status, 201);
  const offlineRace = await Promise.all([1, 2].map((number) =>
    jsonFetch(`${base}/gift-cards/redeem-offline`, {
      method: "POST",
      body: JSON.stringify({
        eventId: `offline-race-event-${stamp}-${number}`,
        allowanceId: `${raceCardId}-allowance`,
        cardId: raceCardId,
        storeId: `${storePrefix}-offline-race`,
        terminalId: `terminal-offline-race-${number}`,
        amountMinor: 300,
        signature: raceAllowance.body.signature
      })
    })
  ));
  assert.deepEqual(offlineRace.map((item) => item.status).sort(), [201, 409]);
  const raceReconcile = await jsonFetch(`${base}/gift-cards/reconcile`, {
    method: "POST",
    body: JSON.stringify({ cardId: raceCardId })
  });
  assert.equal(raceReconcile.status, 200);
  assert.equal(raceReconcile.body.reconciledMinor, 300);
  assert.equal(raceReconcile.body.overspendMinor, 0);
  const repeatedRaceReconcile = await jsonFetch(
    `${base}/gift-cards/reconcile`,
    {
      method: "POST",
      body: JSON.stringify({ cardId: raceCardId })
    }
  );
  assert.equal(repeatedRaceReconcile.body.reconciledMinor, 0);
  assert.equal(repeatedRaceReconcile.body.unsettledOfflineEvents, 0);

  const allowanceCardId = `allowance-cap-${stamp}`;
  const capCard = await jsonFetch(`${base}/gift-cards`, {
    method: "POST",
    body: JSON.stringify({
      cardId: allowanceCardId,
      balanceMinor: 500,
      hardOverspendLimitMinor: 300
    })
  });
  assert.equal(capCard.status, 201);
  const capRequests = await Promise.all([1, 2].map((number) =>
    jsonFetch(`${base}/gift-cards/allowances`, {
      method: "POST",
      body: JSON.stringify({
        allowanceId: `${allowanceCardId}-${number}`,
        cardId: allowanceCardId,
        storeId: `${storePrefix}-cap-${number}`,
        assignedMinor: 500,
        expiresAt: new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString()
      })
    })
  ));
  assert.deepEqual(capRequests.map((item) => item.status).sort(), [201, 409]);

  const eventCardId = `offline-event-card-${stamp}`;
  const eventCard = await jsonFetch(`${base}/gift-cards`, {
    method: "POST",
    body: JSON.stringify({
      cardId: eventCardId,
      balanceMinor: 1000,
      hardOverspendLimitMinor: 500
    })
  });
  assert.equal(eventCard.status, 201);
  const eventAllowance = await jsonFetch(`${base}/gift-cards/allowances`, {
    method: "POST",
    body: JSON.stringify({
      allowanceId: `${eventCardId}-allowance`,
      cardId: eventCardId,
      storeId: `${storePrefix}-event-store`,
      assignedMinor: 400,
      expiresAt: new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString()
    })
  });
  assert.equal(eventAllowance.status, 201);
  const invalidSignature = await jsonFetch(`${base}/gift-cards/redeem-offline`, {
    method: "POST",
    body: JSON.stringify({
      eventId: `invalid-signature-${stamp}`,
      allowanceId: `${eventCardId}-allowance`,
      cardId: eventCardId,
      storeId: `${storePrefix}-event-store`,
      terminalId: `terminal-${stamp}`,
      amountMinor: 300,
      signature: "invalid"
    })
  });
  assert.equal(invalidSignature.status, 409);
  const offlineEvent = event(
    `offline-ingest-${stamp}`,
    `${storePrefix}-event-store`,
    "giftcard_redeem",
    undefined,
    300,
    day
  );
  offlineEvent.payload = {
    cardId: eventCardId,
    allowanceId: `${eventCardId}-allowance`,
    amountMinor: 300,
    online: false,
    signature: eventAllowance.body.signature
  };
  const ingestedOffline = await jsonFetch(`${base}/events/batch`, {
    method: "POST",
    body: JSON.stringify({ events: [offlineEvent] })
  });
  assert.equal(ingestedOffline.status, 202);
  const replayedOffline = await jsonFetch(`${base}/events/batch`, {
    method: "POST",
    body: JSON.stringify({ events: [offlineEvent] })
  });
  assert.equal(replayedOffline.status, 202);
  assert.equal(replayedOffline.body.duplicates, 1);
  const offlineEventReconcile = await jsonFetch(`${base}/gift-cards/reconcile`, {
    method: "POST",
    body: JSON.stringify({ cardId: eventCardId })
  });
  assert.equal(offlineEventReconcile.body.reconciledMinor, 300);

  const reservationCardId = `reserved-card-${stamp}`;
  const reservationCard = await jsonFetch(`${base}/gift-cards`, {
    method: "POST",
    body: JSON.stringify({
      cardId: reservationCardId,
      balanceMinor: 1000,
      hardOverspendLimitMinor: 200
    })
  });
  assert.equal(reservationCard.status, 201);
  const reservationAllowance = await jsonFetch(`${base}/gift-cards/allowances`, {
    method: "POST",
    body: JSON.stringify({
      allowanceId: `${reservationCardId}-allowance`,
      cardId: reservationCardId,
      storeId: `${storePrefix}-reserved`,
      assignedMinor: 800,
      expiresAt: new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString()
    })
  });
  assert.equal(reservationAllowance.status, 201);
  const overReservedOnline = await jsonFetch(
    `${base}/gift-cards/redeem-online`,
    {
      method: "POST",
      body: JSON.stringify({
        eventId: `over-reserved-online-${stamp}`,
        cardId: reservationCardId,
        storeId: `${storePrefix}-online`,
        terminalId: `terminal-over-reserved-${stamp}`,
        amountMinor: 401
      })
    }
  );
  assert.equal(overReservedOnline.status, 409);
  const withinReserveOnline = await jsonFetch(
    `${base}/gift-cards/redeem-online`,
    {
      method: "POST",
      body: JSON.stringify({
        eventId: `within-reserve-online-${stamp}`,
        cardId: reservationCardId,
        storeId: `${storePrefix}-online`,
        terminalId: `terminal-within-reserve-${stamp}`,
        amountMinor: 300
      })
    }
  );
  assert.equal(withinReserveOnline.status, 201);
  const withinReserveOffline = await jsonFetch(
    `${base}/gift-cards/redeem-offline`,
    {
      method: "POST",
      body: JSON.stringify({
        eventId: `within-reserve-offline-${stamp}`,
        allowanceId: `${reservationCardId}-allowance`,
        cardId: reservationCardId,
        storeId: `${storePrefix}-reserved`,
        terminalId: `terminal-reserved-${stamp}`,
        amountMinor: 800,
        signature: reservationAllowance.body.signature
      })
    }
  );
  assert.equal(withinReserveOffline.status, 201);
  const reservationReconcile = await jsonFetch(
    `${base}/gift-cards/reconcile`,
    {
      method: "POST",
      body: JSON.stringify({ cardId: reservationCardId })
    }
  );
  assert.equal(reservationReconcile.body.overspendMinor, 100);
  assert.equal(reservationReconcile.body.flagged, false);

  const totalsResponse = await jsonFetch(`${base}/totals`);
  assert.equal(totalsResponse.status, 200);
  const rows = totalsResponse.body.filter((row) =>
    row.store_id.startsWith(storePrefix));
  const rowFor = (storeId, date) => rows.find((row) =>
    row.store_id === storeId && String(row.business_date).slice(0, 10) === date);
  assert.equal(Number(rowFor(orphanReturnStore, day).total_minor), 800);
  assert.equal(Number(rowFor(voidStore, day)?.total_minor || 0), 0);
  assert.equal(Number(rowFor(partialReturnStore, day)?.total_minor || 0), 0);
  assert.equal(Number(rowFor(overReturnStore, day).total_minor), 1000);
  assert.equal(Number(rowFor(closeStore, day).total_minor), 1200);
  assert.equal(rowFor(closeStore, day).closed, true);
  assert.equal(Number(rowFor(closeStore, "2026-11-29").adjustment_minor), 75);
  assert.equal(Number(rowFor(late48Store, late48Date).total_minor), 0);
  assert.equal(Number(rowFor(late48Store, nextDate(late48Date)).adjustment_minor), 250);

  const rebuildOne = await jsonFetch(`${base}/read-model/rebuild`, { method: "POST" });
  assert.equal(rebuildOne.status, 200);
  const rebuildTwo = await jsonFetch(`${base}/read-model/rebuild`, { method: "POST" });
  assert.equal(rebuildTwo.status, 200);
  assert.equal(rebuildOne.body.sha256, rebuildTwo.body.sha256,
    "rebuilding the same event log must produce the same totals checksum");
  if (process.env.VERIFY_DROP_REBUILD === "true") {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL is required for the destructive rebuild check");
    }
    const { Pool } = require("pg");
    const database = new Pool({ connectionString: process.env.DATABASE_URL });
    try {
      await database.query("TRUNCATE store_day_totals");
    } finally {
      await database.end();
    }
    const rebuildAfterDrop = await jsonFetch(`${base}/read-model/rebuild`, {
      method: "POST"
    });
    assert.equal(rebuildAfterDrop.status, 200);
    assert.equal(rebuildOne.body.sha256, rebuildAfterDrop.body.sha256,
      "deleting and rebuilding the read model must preserve its checksum");
  }

  console.log(JSON.stringify({
    passed: true,
    assertions: [
      "orphan return resolves when its sale arrives",
      "orphan void cancels its later sale",
      "void after a partial return cancels only the remaining sale value",
      "returns cannot exceed the referenced sale amount",
      "failed batches roll back atomically",
      "event IDs with conflicting payloads are rejected",
      "closed days stay fixed and consecutive closures are skipped",
      "48-hour late event is accepted as a next-day adjustment",
      "concurrent online redemptions cannot overspend",
      "40 cards reconcile concurrent offline store redemptions",
      "one offline allowance cannot be spent concurrently twice",
      "concurrent allowance issuance respects the card-wide cap",
      "online spending preserves the configured offline overspend bound",
      "offline event uploads require and consume a signed allowance",
      "rebuild checksum is deterministic",
      ...(process.env.VERIFY_DROP_REBUILD === "true"
        ? ["delete-and-rebuild restores the same checksum"]
        : [])
    ],
    offlineCards: 40,
    offlineAllowances: allowanceCount,
    offlineRedemptions: offlineResults.length
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
