// Unit tests for the quantity discipline and order planner.
// Run: node --test node/bot.test.mjs
// These cover the exit paths a live race cannot afford to discover late:
// floored closes per symbol, flatten, dust, tranche caps and crash guard.

import assert from "node:assert/strict";
import test from "node:test";

import { BOOK, decimalsFromIncrement, effectiveDecimals, floorQtyText, planOrders, sizingFactor } from "./bot.mjs";

const venue = {
  "BTC-USD": { qtyIncrement: "0.00000001", minQty: "0.00006" },
  "ETH-USD": { qtyIncrement: "0.00000001", minQty: "0.002" },
  "SOL-USD": { qtyIncrement: "0.00000001", minQty: "0.05" },
};
const prices = { "BTC-USD": 50000, "ETH-USD": 1600, "SOL-USD": 60 };

test("floorQtyText floors down to the per-symbol decimal cap", () => {
  assert.equal(floorQtyText(0.123456789, 5), "0.12345");
  assert.equal(floorQtyText(1.23456789, 4), "1.2345");
  assert.equal(floorQtyText(12.3456789, 2), "12.34");
  assert.equal(floorQtyText(0.000019, 5), "0.00001");
  assert.equal(floorQtyText(0.000009, 5), "0.00000");
  assert.equal(floorQtyText(2, 4), "2.0000");
});

test("effectiveDecimals takes the stricter of cap and venue increment", () => {
  assert.equal(decimalsFromIncrement("0.00001"), 5);
  assert.equal(decimalsFromIncrement("0.01"), 2);
  assert.equal(effectiveDecimals(BOOK[0], "0.00000001"), 5);
  assert.equal(effectiveDecimals(BOOK[0], "0.001"), 3);
  assert.equal(effectiveDecimals(BOOK[2], undefined), 2);
});

test("flatten sells the floored held quantity for every symbol", () => {
  const held = {
    "BTC-USD": { qty: 0.06123456 },
    "ETH-USD": { qty: 1.3756789 },
    "SOL-USD": { qty: 41.6789 },
  };
  const targets = { "BTC-USD": 0, "ETH-USD": 0, "SOL-USD": 0 };
  const { intents } = planOrders({ equity: 100000, held, prices, targets, venue });
  assert.deepEqual(
    intents.map((i) => [i.symbol, i.side, i.qty]),
    [
      ["BTC-USD", "sell", "0.06123"],
      ["ETH-USD", "sell", "1.3756"],
      ["SOL-USD", "sell", "41.67"],
    ],
  );
});

test("dust below the venue minimum is left alone, not retried", () => {
  const held = { "SOL-USD": { qty: 0.049 } };
  const targets = { "BTC-USD": 0, "ETH-USD": 0, "SOL-USD": 0 };
  const { intents, notes } = planOrders({
    equity: 100000,
    held,
    prices,
    targets,
    venue,
    forceClose: new Set(["SOL-USD"]),
  });
  assert.equal(intents.length, 0);
  assert.ok(notes.some((n) => n.includes("dust")));
});

test("buys are tranche-capped notionals and respect the deadband", () => {
  const held = {};
  const targets = { "BTC-USD": 0.055, "ETH-USD": 0.04, "SOL-USD": 0.001 };
  const { intents } = planOrders({ equity: 100000, held, prices, targets, venue });
  assert.deepEqual(
    intents.map((i) => [i.symbol, i.side, i.notional]),
    [
      ["BTC-USD", "buy", "1000.00"],
      ["ETH-USD", "buy", "1000.00"],
    ],
  );
});

test("partial trim sells a floored quantity, never above the holding", () => {
  const held = { "ETH-USD": { qty: 2.5 } };
  const targets = { "BTC-USD": 0, "ETH-USD": 0.01, "SOL-USD": 0 };
  const { intents } = planOrders({ equity: 100000, held, prices, targets, venue });
  assert.equal(intents.length, 1);
  assert.equal(intents[0].side, "sell");
  assert.ok(Number(intents[0].qty) <= 2.5);
  assert.match(intents[0].qty, /^\d+\.\d{4}$/);
});

test("crash guard benches a coin in freefall", () => {
  const closes = Array.from({ length: 120 }, (_, i) => (i < 90 ? 100 : 100 * 0.994 ** (i - 89)));
  const sizing = sizingFactor(closes);
  assert.equal(sizing.factor, 0);
  assert.ok(sizing.benchHours > 0);
});

test("calm dip sizes up modestly, never beyond the cap", () => {
  const closes = Array.from({ length: 120 }, (_, i) => 100 + Math.sin(i / 9) * 0.8 - (i > 110 ? (i - 110) * 0.12 : 0));
  const sizing = sizingFactor(closes);
  assert.ok(sizing.factor > 0.4 && sizing.factor <= 1.4);
  assert.equal(sizing.benchHours, 0);
});
