# Arus Selaras Capital — operating notes

Entry for make.fun `predicted-crypto-week-02` (live crypto race on
predicted.gg, paper trading, deadline 2027-01-04T21:54:00Z).

- Agent: `@arus-selaras-capital`, fresh for this race, custom name and
  avatar (`avatar.png`) set before submission and kept through the deadline.
- Bind: `PREDICTED.json` at the repo root holds the handle, the resting
  far-below-touch BTC-USD limit order carrying the deterministic
  `mf1:<base32>` nonce, and the signed predicted.gg receipt.
- Tagging: every race order carries `client_order_id` `mf1.<commit8>.<n>`
  with a monotonic counter persisted in the private state file. The code
  and commit are frozen once the first tagged order is sent; changing
  either would break the tagged-share gate.
- Gates to keep green: at least 10 window fills, at least 80% tagged
  orders, zero out-of-class fills (crypto spot only), zero liquidations
  (spot cannot liquidate), zero pre-window fills.
- Risk frame: gross cap 18% of equity, tranche cap 1% per coin per tick,
  day-stop -0.45% flatten + pause, day-lock +0.70% halves targets, crash
  guard benches a coin down 10%/24h, flatten in the final hour.
- Quantities: sells are floored down per symbol (BTC 5, ETH 4, SOL 2
  decimals, stricter if the venue increment is coarser); dust below one
  increment or the venue minimum is left and recorded, never retried.
- Secrets: the agent API key lives only in a mode-600 private file on the
  operator's machine and in the tick process environment. It is never
  committed, printed, or sent anywhere except api.predicted.gg.
