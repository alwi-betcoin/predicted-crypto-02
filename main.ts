// Arus Selaras Capital — sandbox entrypoint (Node 22, standard library only).
// The make.fun grader runs this file with no network and no secrets. Its one
// job is to copy the bind receipt PREDICTED.json from the repository root
// (/bot in the sandbox) to /output/PREDICTED.json, byte for byte. The live
// spot bot itself runs outside the sandbox from node/bot.mjs.

import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const repoDir = process.env.MAKEFUN_BOT_DIR ?? "/bot";
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";

// Fail loudly rather than copy a malformed bind receipt: the scorer needs a
// handle, a resting bind order carrying the mf1:<base32> nonce, and the
// signed receipt. The bytes themselves are copied unchanged either way.
const receipt = JSON.parse(readFileSync(join(repoDir, "PREDICTED.json"), "utf8"));
const nonce = receipt?.order?.client_order_id;
if (!receipt?.handle || !/^mf1:[a-z2-7]{40}$/.test(nonce ?? "") || !receipt?.receipt?.signature) {
  console.error("PREDICTED.json is missing handle, bind nonce, or receipt signature");
  process.exit(1);
}

mkdirSync(outputDir, { recursive: true });
copyFileSync(join(repoDir, "PREDICTED.json"), join(outputDir, "PREDICTED.json"));
console.log(`PREDICTED.json copied to output for @${receipt.handle}`);
