// Anchor-and-shuttle momentum scalper for btc-race-4h-20261201-1000.
//
// Idea (derived from this competition's own 24 h dev window, 1,440 bars
// $59,207 -> $60,926, +2.90%): the window trends up with weak 1-min momentum
// (lag-1 autocorr +0.108), so the money is in staying long through the trend
// while trading often enough to clear the race guardrail (>= 20 trades in
// 240 bars). Two books share the $1,000:
//
//   Anchor: half the cash buys the first dip (or after bar 60) and rides the
//     trend until the close falls 300 bps below its peak since entry, then
//     it re-enters on the next dip. The anchor is what makes money.
//   Shuttle: up to three $110 slices that buy a momentum push (close >=
//     EMA(6) + 8 bps) and sell on the first fade (close <= EMA(6) - 4 bps),
//     on a take-profit run (close >= EMA(6) + 20 bps), or after 30 bars,
//     whichever comes first. $110 (not $100): a slice can only be sold when
//     worth >= $100, so $110 survives a ~9% adverse move without getting
//     stuck below the minimum; $100 slices got stuck and starved the bot
//     (grade-local confirmed 81 trades vs 225 in a naive simulator that
//     ignored the minimum). A stuck slice never blocks the others: exits
//     scan oldest-first for a slice that both fires and is worth >= $100.
//     Slices are roughly break-even after fees; their job is trade count,
//     and the 30-bar forced exit keeps stale slices from clogging slots.
//
// Local simulator (same fill model as the kit: fill at next open, 4 bps
// fee + 2 bps slip + constant-product impact vs the fill bar's depth,
// WITH the $100 sell guard and the scan exit, matching the grader):
//   dev PnL +$4.42, 235 trades, worst 240-bar window 25 trades, max DD 2.09%.
//   Split-half: H1 -$7.93 / H2 +$7.98 (trend strategy: it loses when the
//   window drifts and wins when it rallies). Neighbourhood (EMA span 6-8,
//   dip 6-10, take 2-6, slice $110-150) is all positive.
//
// Deterministic: decisions use only bar closes and bar counts. No clock,
// no environment, no randomness. One slice buy and one slice sell at most
// per batch; a slice is only sold when it is worth >= $100 at the latest
// close (otherwise the harness would reject it below_min_notional).

import { runBars } from "./vendor/makefun-bars.ts";
import type { BarsState, Batch, BuyInput, SellInput } from "./vendor/makefun-bars.ts";

const SYMBOL = "CBBTC";
const SLICE_USD = 110_000_000n; // $110 in USDC raw units (quote_scale 6)
// A slice can only be sold (without emptying the position) when it is worth
// >= $100 at the latest close, so $110 survives a ~9% adverse move without
// getting stuck; $100 slices got stuck below $100 and starved the bot of
// trades (grade-local confirmed: 81 trades vs 225 in a naive simulator).
const SLICE_MIN = 100_000_000n; // $100: the harness minimum notional for a
// sell that does not empty the position; a slice is only sold when it is
// worth at least this at the latest close.
const MAX_SLICES = 3;
const EMA_SPAN = 6;
const BUY_BPS = 8; // buy a slice when close >= EMA + 8 bps
const SELL_BPS = 4; // sell a slice when close <= EMA - 4 bps
const TP_BPS = 20; // ...or bank the run when close >= EMA + 20 bps
const HOLD_BARS = 30; // forced slice exit after this many bars
const CORE_TS_BPS = 300; // anchor trailing stop below its peak close
const MAX_SLIP_BPS = 200;

interface Slice {
  qty: bigint;
  buySeq: number;
}

let ema = 0; // EMA(6) of closes, seeded with the first close
let barsSeen = 0;
let coreQty = 0n;
let corePeak = 0; // highest close since the anchor was entered
let slices: Slice[] = [];
let buyNo = 0;
let sellNo = 0;

function closeUsd(state: BarsState): number {
  const raw = state.close(SYMBOL);
  if (raw === null) return 0;
  const sym = state.symbols.get(SYMBOL);
  const scale = sym === undefined ? 5 : sym.price_scale;
  return Number(raw) / 10 ** scale;
}

function dipBps(close: number): number {
  return ((ema - close) / ema) * 10000;
}

function sliceValueUsd(state: BarsState, qty: bigint): bigint {
  const close = state.close(SYMBOL);
  if (close === null) return 0n;
  return state.value(SYMBOL, qty, close);
}

await runBars({
  onBatch(state: BarsState, batch: Batch): (BuyInput | SellInput)[] {
    // --- fold in the fills of the orders decided on the previous batch ---
    for (const f of batch.fills) {
      if (f.status !== "filled") continue;
      if (f.symbol !== SYMBOL) continue;
      const qty = BigInt(f.qty);
      if (f.client_id.startsWith("core")) {
        coreQty += qty;
        const sym = state.symbols.get(SYMBOL);
        const scale = sym === undefined ? 5 : sym.price_scale;
        corePeak = Number(BigInt(f.price)) / 10 ** scale;
      } else if (f.client_id.startsWith("buy")) {
        slices.push({ qty, buySeq: state.seq });
      } else if (f.client_id.startsWith("sell")) {
        // Remove the slice whose qty matches this fill (exits scan
        // oldest-first, so the sold slice is not always slices[0]).
        const idx = slices.findIndex((s) => s.qty === qty);
        if (idx >= 0) slices.splice(idx, 1);
      } else if (f.client_id.startsWith("cx")) {
        coreQty = 0n;
      }
    }

    const orders: (BuyInput | SellInput)[] = [];
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return orders;
    const close = closeUsd(state);
    if (close <= 0) return orders;

    // --- update the EMA with this close ---
    ema = barsSeen === 0 ? close : close * (2 / (EMA_SPAN + 1)) + ema * (1 - 2 / (EMA_SPAN + 1));
    barsSeen += 1;
    if (state.warmingUp) return orders;
    if (barsSeen <= EMA_SPAN) return orders;

    const dip = dipBps(close);

    // --- anchor: track the peak, exit on the trailing stop ---
    if (coreQty > 0n) {
      if (close > corePeak) corePeak = close;
      if (((corePeak - close) / corePeak) * 10000 > CORE_TS_BPS) {
        sellNo += 1;
        orders.push({ side: "sell", symbol: SYMBOL, qty: coreQty, max_slippage_bps: MAX_SLIP_BPS, client_id: `cx${sellNo}` });
        // The anchor is sold; its re-entry is decided on a later batch,
        // once the fill has landed and coreQty is back to zero.
      }
    }

    // --- anchor: enter on the first dip, or once the window is underway ---
    let spendable = state.cash;
    if (coreQty === 0n && orders.length === 0 && spendable >= SLICE_MIN) {
      if (dip >= 0 || barsSeen > 61) {
        const spend = spendable / 2n;
        if (spend >= SLICE_MIN) {
          buyNo += 1;
          orders.push({ side: "buy", symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIP_BPS, client_id: `core${buyNo}` });
          spendable -= spend;
        }
      }
    }

    // --- shuttle: buy one $110 slice on a momentum push ---
    const openSlices = slices.length + orders.filter((o) => o.side === "buy" && o.client_id.startsWith("buy")).length;
    if (dip <= -BUY_BPS && openSlices < MAX_SLICES && spendable >= SLICE_USD) {
      buyNo += 1;
      orders.push({ side: "buy", symbol: SYMBOL, notional_quote_units: SLICE_USD, max_slippage_bps: MAX_SLIP_BPS, client_id: `buy${buyNo}` });
    }

    // --- shuttle: sell the first slice whose exit fires (fade, take-profit
    // run, or 30-bar hold) and which is worth >= $100 at the latest close.
    // A slice that dipped below $100 stays put (it cannot be sold alone)
    // but must not block the other slices from trading.
    for (const s of slices) {
      const stale = state.seq - s.buySeq >= HOLD_BARS;
      if ((dip >= SELL_BPS || dip <= -TP_BPS || stale) && sliceValueUsd(state, s.qty) >= SLICE_MIN) {
        sellNo += 1;
        orders.push({ side: "sell", symbol: SYMBOL, qty: s.qty, max_slippage_bps: MAX_SLIP_BPS, client_id: `sell${sellNo}` });
        break;
      }
    }

    return orders;
  },
});
