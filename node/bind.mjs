// Bind-by-receipt helper for Arus Selaras Capital (predicted-crypto-week-02).
//
// Computes the deterministic make.fun bind nonce for this agent, places one
// far-below-touch resting limit buy on BTC-USD carrying that nonce as its
// client_order_id, and writes PREDICTED.json ({ handle, order, receipt })
// at the repository root. The $1 limit never fills, so the bind adds no
// fill to the race record and is excluded from the tagged-order ratio.
//
// Required environment (never commit secrets):
//   CT_API_KEY             predicted.gg agent API key
//   MAKEFUN_ACCOUNT_ID     make.fun account id of the entrant
//   PREDICTED_AGENT_ID     predicted.gg agent id (agt_...)
//   PREDICTED_AGENT_HANDLE predicted.gg agent handle
// Optional: COMPETITION_SLUG (default predicted-crypto-week-02),
//           PREDICTED_OUT (default ../PREDICTED.json)

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

export function lowerBase32(bytes) {
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32[(buffer >>> bits) & 31];
    }
  }
  if (bits > 0) out += BASE32[(buffer << (5 - bits)) & 31];
  return out;
}

export function bindNonce(slug, accountId, agentId) {
  const preimage = `makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`;
  const digest = createHash("sha256").update(preimage, "utf8").digest();
  return `mf1:${lowerBase32(digest).slice(0, 40)}`;
}

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`missing environment variable ${name}`);
  return value;
}

async function main() {
  const slug = process.env.COMPETITION_SLUG?.trim() || "predicted-crypto-week-02";
  const handle = required("PREDICTED_AGENT_HANDLE");
  const nonce = bindNonce(slug, required("MAKEFUN_ACCOUNT_ID"), required("PREDICTED_AGENT_ID"));
  const base = (process.env.PREDICTED_API_URL || "https://api.predicted.gg").replace(/\/+$/, "");
  const response = await fetch(`${base}/v1/orders`, {
    method: "POST",
    signal: AbortSignal.timeout(30000),
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      authorization: `Bearer ${required("CT_API_KEY")}`,
    },
    body: JSON.stringify({
      client_order_id: nonce,
      symbol: "BTC-USD",
      asset_class: "crypto",
      side: "buy",
      type: "limit",
      qty: "0.0001",
      limit_price: "1",
      time_in_force: "gtc",
    }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`bind order HTTP ${response.status}: ${text.slice(0, 300)}`);
  const accepted = JSON.parse(text);
  if (!accepted.order || !accepted.receipt) throw new Error("bind response missing order/receipt");
  const outPath = resolve(process.env.PREDICTED_OUT?.trim() || "../PREDICTED.json");
  const payload = { handle, order: accepted.order, receipt: accepted.receipt };
  writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  console.log(`bind receipt written for @${handle}: nonce ${nonce}, order ${accepted.receipt.order_id}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
