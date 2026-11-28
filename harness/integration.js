"use strict";

async function jsonFetch(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { "content-type": "application/json", ...(options.headers || {}) }
  });
  const body = await response.json();
  return { status: response.status, body };
}

async function main() {
  const base = process.env.API_URL || "http://localhost:3000";
  const stamp = Date.now();

  await jsonFetch(`${base}/gift-cards`, {
    method: "POST",
    body: JSON.stringify({
      cardId: `card-${stamp}`,
      balanceMinor: 3000,
      offlineMode: "lease",
      perCardLimitMinor: 2500,
      hardOverspendLimitMinor: 2000
    })
  });

  const first = await jsonFetch(`${base}/gift-cards/redeem-online`, {
    method: "POST",
    body: JSON.stringify({
      eventId: `gift-${stamp}-1`,
      cardId: `card-${stamp}`,
      storeId: "X",
      terminalId: "terminal-x",
      amountMinor: 2000
    })
  });
  const duplicate = await jsonFetch(`${base}/gift-cards/redeem-online`, {
    method: "POST",
    body: JSON.stringify({
      eventId: `gift-${stamp}-1`,
      cardId: `card-${stamp}`,
      storeId: "X",
      terminalId: "terminal-x",
      amountMinor: 2000
    })
  });
  const second = await jsonFetch(`${base}/gift-cards/redeem-online`, {
    method: "POST",
    body: JSON.stringify({
      eventId: `gift-${stamp}-2`,
      cardId: `card-${stamp}`,
      storeId: "Y",
      terminalId: "terminal-y",
      amountMinor: 2000
    })
  });

  const batch = await jsonFetch(`${base}/events/batch`, {
    method: "POST",
    body: JSON.stringify({
      events: [
        {
          eventId: `sale-${stamp}`,
          terminalId: "terminal-x",
          storeId: "12",
          type: "sale",
          occurredAt: "2026-11-28T21:00:00Z",
          terminalSequence: 1,
          payload: { saleId: `s-${stamp}`, amountMinor: 450, businessDate: "2026-11-28" }
        },
        {
          eventId: `sale-${stamp}`,
          terminalId: "terminal-x",
          storeId: "12",
          type: "sale",
          occurredAt: "2026-11-28T21:00:00Z",
          terminalSequence: 1,
          payload: { saleId: `s-${stamp}`, amountMinor: 450, businessDate: "2026-11-28" }
        }
      ]
    })
  });
  const rebuild = await jsonFetch(`${base}/read-model/rebuild`, { method: "POST" });

  let offlineApproved = 0;
  let offlineRejected = 0;
  for (let i = 0; i < 40; i++) {
    const cardId = `offline-card-${stamp}-${i}`;
    await jsonFetch(`${base}/gift-cards`, {
      method: "POST",
      body: JSON.stringify({
        cardId,
        balanceMinor: 3000,
        offlineMode: "mixed",
        perCardLimitMinor: 500,
        hardOverspendLimitMinor: 500
      })
    });
    for (const [storeIndex, storeId] of ["A", "B", "C", "D", "E"].entries()) {
      if (storeIndex >= 2 + (i % 4)) break;
      const allowance = await jsonFetch(`${base}/gift-cards/allowances`, {
        method: "POST",
        body: JSON.stringify({
          allowanceId: `${cardId}-${storeId}`,
          cardId,
          storeId,
          assignedMinor: 500,
          expiresAt: new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString()
        })
      });
      if (allowance.status === 201) offlineApproved += 1;
      else offlineRejected += 1;
    }
  }

  console.log(JSON.stringify({
    cardId: `card-${stamp}`,
    onlineFirst: first,
    duplicateReplay: duplicate,
    competingOnlineRedemption: second,
    eventBatch: batch,
    rebuild,
    offlineAllowances: { approved: offlineApproved, rejected: offlineRejected }
  }, null, 2));
}

main();
