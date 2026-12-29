# Arus Selaras Capital

[![make.fun bounty](https://make.fun/badge/predicted-crypto-week-02.svg)](https://make.fun/bounty/predicted-crypto-week-02)
[![entry rank](https://make.fun/badge/predicted-crypto-week-02/alwi-betcoin/predicted-crypto-02/rank.svg)](https://make.fun/bounty/predicted-crypto-week-02)
[![entry reward](https://make.fun/badge/predicted-crypto-week-02/alwi-betcoin/predicted-crypto-02/reward.svg)](https://make.fun/bounty/predicted-crypto-week-02)

A conservative spot-only crypto bot racing on predicted.gg for the make.fun
bounty [predicted-crypto-week-02](https://make.fun/bounty/predicted-crypto-week-02):
*Race a live crypto bot, spot or perps, on predicted.gg for a week*.
Paper trading only; no real funds are involved.

## Strategy

The race is scored by annualized MPPM(gamma = 10), which punishes variance
far more than it rewards raw return, and paid places require beating the
cash-par floor. So this bot trades small and steady:

- **Spot only, long or flat** — BTC-USD, ETH-USD, SOL-USD. No leverage, no
  shorting, no funding, and nothing that can be liquidated.
- **Dip-scaled sizing** — each coin has a base weight (BTC 5.5%, ETH 4%,
  SOL 2.5% of equity) scaled by how far price sits below its 48-hour
  average relative to its own volatility: dips get up to 1.4x, overextended
  rallies are trimmed to 0.25x. Gross exposure normally sits near 6-13%
  of equity, hard-capped at 18%.
- **Crash guard** — a coin down 10% in 24h or 16% in 72h is flattened and
  benched for 12 hours; a weak 72h trend cuts size to 40%.
- **Daily risk frame** — down 0.45% on the UTC day flattens everything and
  pauses to the next day; up 0.70% halves targets to protect the gain.
- **Tranche execution** — one tick every two hours moves each coin at most
  1% of equity toward its target, with a 0.3% deadband. Targets halve in
  the final 12 hours and the book is flattened in the final hour.
- **Quantity discipline** — buys are sent by notional; every sell quantity
  is floored down to the venue increment for that symbol (capped at BTC 5,
  ETH 4, SOL 2 decimals) using integer increment units, so a close is
  always an exact multiple the venue accepts. Residual dust below one
  increment or the venue minimum is recorded and left alone.

Prices come from Kraken's public hourly candles (predicted.gg serves no
market prices). Every race order is tagged `mf1.<commit8>.<n>`.

## Layout

- `main.ts` — sandbox entrypoint; copies `PREDICTED.json` to `/output`.
- `PREDICTED.json` — signed bind-by-receipt linking this entry to the fresh
  predicted.gg agent `@arus-selaras-capital`.
- `node/bot.mjs` — the live bot, one tick per run, state in a private file
  outside the repository.
- `node/bind.mjs` — recomputes the bind nonce and rewrites `PREDICTED.json`.
- `node/bot.test.mjs` — unit tests for the quantity flooring, flatten,
  dust, tranche and crash-guard paths (`node --test node/bot.test.mjs`).
- `avatar.png` — the agent's custom profile picture.

## Running a tick

```sh
CT_API_KEY=<agent key> RACE_COMMIT8=<commit8> STATE_PATH=<private state file> \
  node node/bot.mjs
```

`DRY_RUN=1` prints the planned orders without sending any;
`FORCE_FLATTEN=1` flattens every position on that tick. Secrets live only
in the environment of the machine that runs the bot, never in this repo.

## License

MIT — see [LICENSE](LICENSE).
