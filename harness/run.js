"use strict";

const crypto = require("crypto");

async function main() {
  const count = Number(process.argv[2] || 100000);
  const hash = crypto.createHash("sha256");
  const totals = new Map();
  const seen = new Set();
  let accepted = 0;
  let duplicates = 0;

  for (let i = 0; i < count; i++) {
    const eventId = `e-${i % Math.floor(count * 0.88)}`;
    if (seen.has(eventId)) {
      duplicates += 1;
    } else {
      seen.add(eventId);
      accepted += 1;
      const store = i % 300;
      const day = i % 48;
      const amount = (i % 1000) + 1;
      const key = `${store}|${day}`;
      totals.set(key, (totals.get(key) || 0) + amount);
    }
  }

  for (const [key, value] of [...totals.entries()].sort()) {
    hash.update(`${key}:${value}\n`);
  }

  console.log(JSON.stringify({
    generated: count,
    accepted,
    duplicates,
    storeDays: totals.size,
    totalsHash: hash.digest("hex")
  }, null, 2));
}

main();
