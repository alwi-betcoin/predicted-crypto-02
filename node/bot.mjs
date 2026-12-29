// Arus Selaras Capital — conservative spot-only crypto bot for the
// make.fun predicted-crypto-week-02 race on predicted.gg (paper trading).
//
// Strategy, in one paragraph: hold small long spot positions in BTC, ETH and
// SOL (no leverage, no shorting, no funding, nothing that can liquidate),
// sized by how far each coin sits below its 48-hour average relative to its
// own volatility. Dips get a larger slice, overextended rallies get trimmed,
// a hard crash guard flattens a coin that is falling fast, and a daily stop
// flattens everything. Gross exposure stays near 6-13% of equity because
// the race is scored by MPPM(gamma=10), which punishes variance far more
// than it rewards raw return. Orders move in small tranches once per tick
// (the scheduler runs this file every two hours), every race order is
// tagged mf1.<commit8>.<n>, and the book is flattened in the final hour.
//
// Quantity discipline (the lesson of a refused close in an earlier race):
// every quantity-based order is floored DOWN to the venue increment for
// that symbol, capped at BTC 5 / ETH 4 / SOL 2 decimals, using integer
// units of the increment. A residual below one increment or below the
// venue minimum quantity is dust: it is recorded and left alone instead
// of being retried every tick. Buys are sent by notional, sells by floored
// quantity, and a flatten sells the floored held quantity, never a
// quantity recomputed from a dollar target at full precision.
//
// Environment (never commit secrets):
//   CT_API_KEY     predicted.gg agent API key (required)
//   RACE_COMMIT8   first 8 hex chars of the submitted commit (required)
//   STATE_PATH     state file path (default: ../private/state.json)
//   DRY_RUN=1      print planned orders, send nothing
//   FORCE_FLATTEN=1  flatten every position this tick (manual/test path)

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const API_BASE = (process.env.PREDICTED_API_URL || "https://api.predicted.gg").replace(/\/+$/, "");
const DEADLINE_MS = Date.parse("2027-01-04T21:54:00Z");
const FINAL_FLATTEN_MS = DEADLINE_MS - 60 * 60 * 1000;
const TAPER_MS = DEADLINE_MS - 12 * 60 * 60 * 1000;
const GROSS_CAP = 0.18;
const TRANCHE_CAP = 0.01;
const DEADBAND = 0.003;
const DAY_STOP = -0.0045;
const DAY_LOCK = 0.007;
const DUST_VALUE_USD = 5;

export const BOOK = [
  { symbol: "BTC-USD", base: "BTC", kraken: "XBTUSD", baseWeight: 0.055, qtyDecimals: 5 },
  { symbol: "ETH-USD", base: "ETH", kraken: "ETHUSD", baseWeight: 0.04, qtyDecimals: 4 },
  { symbol: "SOL-USD", base: "SOL", kraken: "SOLUSD", baseWeight: 0.025, qtyDecimals: 2 },
];

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/** Decimals implied by a venue qty_increment string such as "0.00001". */
export function decimalsFromIncrement(incrementText) {
  const text = String(incrementText ?? "").trim();
  const match = /^0\.(\d+)$/.exec(text);
  if (!match) return null;
  const decimals = match[1].replace(/0+$/, "").length;
  return decimals > 0 ? decimals : null;
}

/**
 * Decimals a sell quantity may carry: the stricter of this strategy's
 * per-symbol cap (BTC 5, ETH 4, SOL 2) and the venue's own increment.
 */
export function effectiveDecimals(bookEntry, venueIncrementText) {
  const venue = decimalsFromIncrement(venueIncrementText);
  if (venue === null) return bookEntry.qtyDecimals;
  return Math.min(bookEntry.qtyDecimals, venue);
}

/**
 * Floor a quantity DOWN to `decimals` places with integer increment units,
 * returned as the exact decimal string an order takes. Never rounds up, so
 * a close can never ask to sell more than is held, and the result is always
 * an exact multiple of the increment the venue accepts.
 */
export function floorQtyText(qty, decimals) {
  const scale = 10 ** decimals;
  const units = Math.floor(Number(qty) * scale + 1e-9);
  if (!Number.isFinite(units) || units <= 0) return (0).toFixed(decimals);
  const whole = Math.floor(units / scale);
  const frac = String(units - whole * scale).padStart(decimals, "0");
  return decimals === 0 ? String(whole) : `${whole}.${frac}`;
}

function ema(values, period) {
  const k = 2 / (period + 1);
  let out = values[0];
  for (let i = 1; i < values.length; i += 1) out = values[i] * k + out * (1 - k);
  return out;
}

function stdev(values) {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

/**
 * Dip-scaled sizing factor from hourly closes, plus the crash guard.
 * Returns { factor, benchHours, note }: factor multiplies the coin's base
 * weight; benchHours > 0 means flatten this coin and sit out that long.
 */
export function sizingFactor(closes) {
  if (!Array.isArray(closes) || closes.length < 80) {
    return { factor: 0.4, benchHours: 0, note: "short history, cautious size" };
  }
  const price = closes[closes.length - 1];
  const anchor = ema(closes.slice(-96), 48);
  const hourly = [];
  for (let i = closes.length - 48; i < closes.length; i += 1) {
    hourly.push(Math.log(closes[i] / closes[i - 1]));
  }
  const dailyVol = Math.max(0.004, stdev(hourly) * Math.sqrt(24));
  const deviation = price / anchor - 1;
  const ret24 = price / closes[closes.length - 25] - 1;
  const ret72 = price / closes[closes.length - 73] - 1;
  if (ret24 <= -0.1 || ret72 <= -0.16) {
    return { factor: 0, benchHours: 12, note: `crash guard ret24=${ret24.toFixed(3)} ret72=${ret72.toFixed(3)}` };
  }
  let factor;
  let note;
  if (deviation > 1.2 * dailyVol) {
    factor = 0.25;
    note = "overextended above anchor, trimmed";
  } else {
    const dip = clamp(-deviation / (1.5 * dailyVol), -1, 1.5);
    factor = clamp(0.55 + 0.45 * dip, 0.15, 1.4);
    note = `dip-scaled dev=${deviation.toFixed(4)} vol=${dailyVol.toFixed(4)}`;
  }
  if (ret72 <= -0.08) {
    factor *= 0.4;
    note += ", weak 72h trend";
  }
  return { factor, benchHours: 0, note };
}

/**
 * Pure order planner. Given equity, held positions, prices and target
 * weights (fraction of equity per symbol), decide this tick's orders.
 * Buys are notional tranches; sells are floored quantities; a zero target
 * (flatten, bench, day-stop) sells the whole floored holding at once.
 */
export function planOrders({ equity, held, prices, targets, venue, forceClose = new Set() }) {
  const intents = [];
  const notes = [];
  let gross = 0;
  for (const entry of BOOK) {
    gross += (held[entry.symbol]?.qty ?? 0) * (prices[entry.symbol] ?? 0);
  }
  for (const entry of BOOK) {
    const price = prices[entry.symbol];
    const qty = held[entry.symbol]?.qty ?? 0;
    if (!price || price <= 0) {
      notes.push(`${entry.symbol}: no price, skipped`);
      continue;
    }
    const value = qty * price;
    const targetValue = (targets[entry.symbol] ?? 0) * equity;
    const gap = targetValue - value;
    const decimals = effectiveDecimals(entry, venue[entry.symbol]?.qtyIncrement);
    const minQty = Number(venue[entry.symbol]?.minQty ?? 0);
    if (targetValue <= 0) {
      if (value < DUST_VALUE_USD && !forceClose.has(entry.symbol)) {
        if (qty > 0) notes.push(`${entry.symbol}: dust $${value.toFixed(2)} left alone`);
        continue;
      }
      const sellText = floorQtyText(qty, decimals);
      if (Number(sellText) <= 0 || Number(sellText) < minQty) {
        notes.push(`${entry.symbol}: floored close ${sellText} below venue minimum, dust left`);
        continue;
      }
      intents.push({ symbol: entry.symbol, side: "sell", qty: sellText, why: "flatten to zero target" });
      continue;
    }
    if (Math.abs(gap) < DEADBAND * equity) continue;
    if (gap > 0) {
      if (gross >= GROSS_CAP * equity) {
        notes.push(`${entry.symbol}: gross cap reached, buy skipped`);
        continue;
      }
      const notional = Math.min(gap, TRANCHE_CAP * equity, 0.2 * equity);
      if (notional < 25) continue;
      intents.push({ symbol: entry.symbol, side: "buy", notional: notional.toFixed(2), why: "tranche toward target" });
      gross += notional;
    } else {
      const sellValue = Math.min(value, -gap, TRANCHE_CAP * equity);
      const sellText = floorQtyText(Math.min(qty, sellValue / price), decimals);
      if (Number(sellText) <= 0 || Number(sellText) < minQty) {
        notes.push(`${entry.symbol}: floored trim ${sellText} below venue minimum, skipped`);
        continue;
      }
      intents.push({ symbol: entry.symbol, side: "sell", qty: sellText, why: "tranche trim toward target" });
    }
  }
  return { intents, notes };
}

async function apiJson(path, init = {}) {
  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    signal: AbortSignal.timeout(30000),
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      authorization: `Bearer ${process.env.CT_API_KEY}`,
      ...(init.headers ?? {}),
    },
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`HTTP ${response.status} ${path}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

async function hourlyCloses(krakenPair) {
  const url = `https://api.kraken.com/0/public/OHLC?pair=${krakenPair}&interval=60`;
  const response = await fetch(url, { signal: AbortSignal.timeout(20000), headers: { accept: "application/json" } });
  if (!response.ok) throw new Error(`Kraken HTTP ${response.status}`);
  const doc = await response.json();
  if (!doc.result) throw new Error(`Kraken: ${(doc.error ?? []).join(", ") || "no result"}`);
  const rows = Object.values(doc.result).find((v) => Array.isArray(v));
  if (!rows) throw new Error("Kraken: no candle rows");
  return rows.map((row) => Number(row[4])).filter((n) => Number.isFinite(n) && n > 0);
}

function loadState(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return { seq: Math.floor(Date.now() / 1000), benchUntil: {}, pausedUntil: 0, dayKey: "", dayStartEquity: 0 };
  }
}

function saveState(path, state) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  renameSync(tmp, path);
}

async function tick() {
  const commit8 = (process.env.RACE_COMMIT8 || "").toLowerCase();
  if (!/^[0-9a-f]{8}$/.test(commit8)) throw new Error("RACE_COMMIT8 must be 8 hex chars of the submitted commit");
  if (!process.env.CT_API_KEY) throw new Error("CT_API_KEY is required");
  const dryRun = process.env.DRY_RUN === "1";
  const forceFlatten = process.env.FORCE_FLATTEN === "1";
  const statePath = resolve(process.env.STATE_PATH || "../private/state.json");
  const state = loadState(statePath);
  const now = Date.now();
  const summary = { at: new Date(now).toISOString(), dryRun, forceFlatten, orders: [], errors: [], notes: [] };

  const [account, positionDoc] = await Promise.all([apiJson("/v1/account"), apiJson("/v1/positions")]);
  const equity = Number(account.equity);
  if (!Number.isFinite(equity) || equity <= 0) throw new Error("account equity unavailable");
  summary.equity = equity;
  const held = {};
  for (const item of positionDoc.items ?? []) {
    held[String(item.symbol)] = { qty: Number(item.qty ?? 0), qtyText: String(item.qty ?? "0") };
  }
  summary.held = held;

  const dayKey = new Date(now).toISOString().slice(0, 10);
  if (state.dayKey !== dayKey) {
    state.dayKey = dayKey;
    state.dayStartEquity = equity;
  }
  const dayReturn = state.dayStartEquity > 0 ? equity / state.dayStartEquity - 1 : 0;
  summary.dayReturn = dayReturn;

  let flattenAll = forceFlatten || now >= FINAL_FLATTEN_MS;
  if (forceFlatten) summary.notes.push("FORCE_FLATTEN requested");
  if (now >= FINAL_FLATTEN_MS) summary.notes.push("final hour: flattening");
  if (!flattenAll && dayReturn <= DAY_STOP) {
    flattenAll = true;
    const nextDay = Date.parse(`${dayKey}T00:00:00Z`) + 24 * 60 * 60 * 1000;
    state.pausedUntil = nextDay;
    summary.notes.push(`day-stop ${(dayReturn * 100).toFixed(3)}%: flatten and pause to next UTC day`);
  }
  const paused = !forceFlatten && now < (state.pausedUntil ?? 0) && now < FINAL_FLATTEN_MS;
  if (paused) summary.notes.push("paused after day-stop");

  const prices = {};
  const targets = {};
  const venue = {};
  for (const entry of BOOK) {
    try {
      const instrument = await apiJson(`/v1/instruments/${encodeURIComponent(entry.symbol)}`);
      venue[entry.symbol] = { qtyIncrement: instrument.qty_increment, minQty: instrument.min_qty };
      if (instrument.tradable === false) summary.notes.push(`${entry.symbol}: venue says not tradable`);
    } catch (err) {
      venue[entry.symbol] = {};
      summary.notes.push(`${entry.symbol}: instrument probe failed (${err.message}); using capped decimals`);
    }
    try {
      const closes = await hourlyCloses(entry.kraken);
      prices[entry.symbol] = closes[closes.length - 1];
      const sizing = sizingFactor(closes);
      summary.notes.push(`${entry.symbol}: price=${prices[entry.symbol]} factor=${sizing.factor.toFixed(3)} ${sizing.note}`);
      if (sizing.benchHours > 0) {
        state.benchUntil[entry.symbol] = now + sizing.benchHours * 60 * 60 * 1000;
      }
      let weight = entry.baseWeight * sizing.factor;
      if (dayReturn >= DAY_LOCK) weight *= 0.5;
      if (now >= TAPER_MS) weight *= 0.5;
      if (now < (state.benchUntil[entry.symbol] ?? 0)) weight = 0;
      targets[entry.symbol] = flattenAll || paused ? 0 : weight;
    } catch (err) {
      summary.errors.push(`${entry.symbol}: price fetch failed: ${err.message}`);
      targets[entry.symbol] = flattenAll ? 0 : null;
      if (flattenAll && held[entry.symbol]?.qty > 0 && !prices[entry.symbol]) {
        // Flatten must not depend on the price feed: value the holding at a
        // placeholder so the planner still emits the floored full close.
        prices[entry.symbol] = 1;
        summary.notes.push(`${entry.symbol}: flatten without live price (placeholder valuation)`);
      }
    }
  }
  for (const entry of BOOK) {
    if (targets[entry.symbol] === null) {
      // No signal this tick: hold what is open, target equals current value.
      const qty = held[entry.symbol]?.qty ?? 0;
      targets[entry.symbol] = prices[entry.symbol] ? (qty * prices[entry.symbol]) / equity : 0;
    }
  }
  summary.targets = targets;

  const forceClose = new Set(
    flattenAll ? BOOK.filter((e) => (held[e.symbol]?.qty ?? 0) > 0).map((e) => e.symbol) : [],
  );
  const { intents, notes } = planOrders({ equity, held, prices, targets, venue, forceClose });
  summary.notes.push(...notes);
  for (const intent of intents) {
    state.seq += 1;
    const clientOrderId = `mf1.${commit8}.${state.seq}`;
    const body = {
      client_order_id: clientOrderId,
      symbol: intent.symbol,
      asset_class: "crypto",
      side: intent.side,
      type: "market",
      time_in_force: "gtc",
      ...(intent.notional ? { notional: intent.notional } : { qty: intent.qty }),
    };
    if (dryRun) {
      summary.orders.push({ ...intent, clientOrderId, status: "dry-run" });
      continue;
    }
    try {
      const accepted = await apiJson("/v1/orders", { method: "POST", body: JSON.stringify(body) });
      summary.orders.push({
        ...intent,
        clientOrderId,
        status: accepted.order?.status ?? "accepted",
        orderId: accepted.receipt?.order_id ?? accepted.order?.id ?? null,
      });
    } catch (err) {
      // One refused order never blocks the rest of the tick.
      summary.errors.push(`${intent.symbol} ${intent.side} refused: ${err.message}`);
      summary.orders.push({ ...intent, clientOrderId, status: "refused" });
    }
    saveState(statePath, state);
  }
  state.lastEquity = equity;
  state.lastTickAt = summary.at;
  saveState(statePath, state);
  console.log(JSON.stringify(summary, null, 2));
  if (summary.errors.length > 0) process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  tick().catch((err) => {
    console.error(`tick failed: ${err.message}`);
    process.exit(1);
  });
}
