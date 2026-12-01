# Anchor-and-shuttle: a 4-hour BTC scalp bot

[![make.fun](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/Fajarmalik755/makefun-btc-race-4h-20261201-v1/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/Fajarmalik755/makefun-btc-race-4h-20261201-v1/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)

Competition: [Race a BTC trading bot live for 4 hours](https://make.fun/bounty/btc-race-4h-20261201-1000)

A bot that trades Coinbase Wrapped BTC (cbBTC) against USDC minute by minute
on 1-minute on-chain bars, starting with $1,000 of paper money. Long only,
one position at a time, 4 hours = 240 bars.

## Strategy

Two books share the $1,000, built from this competition's own 24 h dev
window (1,440 bars, BTC $59,207 -> $60,926, +2.90%): the window trends up
with weak 1-minute momentum (lag-1 autocorr +0.108), so the money is in
staying long through the trend while trading often enough to clear the race
guardrail (>= 20 trades in 240 bars).

- **Anchor (the money-maker):** half the cash buys the first dip (or once
  the window is underway) and rides the trend until the close falls 300 bps
  below its peak since entry, then it re-enters on the next dip.
- **Shuttle (the trade counter):** up to three $110 slices that buy a
  momentum push (close >= EMA(6) + 8 bps) and sell on the first fade
  (close <= EMA(6) - 4 bps), on a take-profit run (close >= EMA(6) + 20
  bps), or after 30 bars, whichever comes first. Slices are roughly
  break-even after fees; their job is trade count.
- **Why $110, not $100:** a slice can only be sold on its own when it is
  worth >= $100 at the latest close (the harness minimum notional). A $100
  slice falls below that on any losing exit and gets stuck, starving the
  bot of trades — a naive simulator ignoring the minimum predicted 225
  trades, the kit grader measured 81. $110 survives a ~9% adverse move,
  and exits scan oldest-first so a stuck slice never blocks the others.

## Files

- `main.ts` — the bot (Node 22, TypeScript type-stripping, stdlib via the
  vendor shim only). Speaks `agent-fun/bars-replay/v1` on stdin/stdout.
- `vendor/makefun-bars.ts` — the kit's protocol shim, copied byte for byte.
- `LICENSE` — MIT.
- `.makefun/owner.json` — ownership claim file for the make.fun account.

## Local grade (dev window, kit's own grader)

Run from the unpacked kit directory:

```
node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process
```

Result: **net PnL +$4.93, 235 trades, max drawdown 2.07%, 0 rejected,
guardrails met, deterministic (L1 regrade reproduced byte for byte)**.
A faithful local simulator (same fill model, with the $100 sell guard)
predicted +$4.42 / 235 trades / worst 240-bar window 25 trades / max DD
2.09%. Split-half: first 12 h -$7.93, second 12 h +$7.98 — a trend
strategy, it loses when the window drifts and wins when it rallies.
