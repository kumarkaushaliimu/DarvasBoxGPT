# DarvasBoxGPT

A **Darvas Box Scanner and Trade Reference Dashboard for NIFTY 500** — technical-only,
daily timeframe. It identifies Darvas boxes, validates breakouts, computes entry /
stop-loss / target levels, tracks trailing stops, ranks opportunities and presents
everything needed to execute trades **manually on another platform**.

> **Hard boundaries:** no fundamental screening, no broker integration, no order
> placement, no automatic BUY/SELL, no intraday signals, no averaging down or
> pyramiding, no automatic target-based exits. Every signal carries an explanation.

The full source specification is in [`SPEC.md`](SPEC.md) (the shared 26-step guide).

## Quick start

```bash
npm test                 # 19 validation / edge-case tests
npm run scan             # fetch NIFTY 500, scan, persist state, build dashboard
npm run scan:limited     # first 50 constituents (faster smoke test)
npm run build            # rebuild index.html from darvas.json + template.html
```

After `npm run scan`, open `index.html` in a browser.

`darvas.json`, `state.json` and `index.html` in the folder are from a 50-symbol
verification scan; the full `npm run scan` refreshes all of NIFTY 500.

## Architecture

| File | Responsibility |
|---|---|
| `lib/config.js` | All thresholds in one place (box, breakout, risk, score) |
| `lib/indicators.js` | Chronological EMA20/50/200, ATR14, RSI14, average volume, 52-week high, returns, CLV, gap |
| `lib/box-detector.js` | Core engine: box lifecycle, breakout validation, risk, trailing stops, exits, signal explanations |
| `lib/scoring.js` | 100-point Buy Score + mandatory-filter override |
| `lib/data.js` | Universe, OHLCV fetch, completed-candle filter, validation, liquidity, benchmark |
| `lib/state.js` | Persistent, idempotent box / signal / trade history |
| `lib/scanner.js` | Enriches engine output for the dashboard; summary and `DATA_STALE` |
| `scan.js` | Daily automation CLI (Phase 9) |
| `build.js` | Injects data into `template.html` → `index.html` |
| `template.html` | Six-section dashboard with SVG candlestick chart |
| `test/edge-cases.test.js` | Phase 10 validation suite |

The engine is a **pure, chronological function** of completed candles. Signal and
record ids are deterministic, so re-running the same scan produces no duplicates.

## Pipeline

1. **Data** — NIFTY 500 (or 200/250) constituents; ≥1y adjusted daily OHLCV;
   incomplete/malformed candles and illiquid names excluded; benchmark returns
   from the NIFTY 500 index for relative strength.
2. **Boxes** — new high → `pendingTop`; confirm after 3 sessions with no higher
   high; track lowest low → confirm bottom after 3 sessions with no lower low.
   Quality gates: height ≤ 15%, duration ≥ 10 sessions, ATR contraction preferred.
   Statuses: `FORMING`, `CONFIRMED`, `BROKEN_UP`, `BROKEN_DOWN`, `INVALIDATED`, `TRADED`.
3. **Trend / RS** — mandatory: close > EMA200, EMA50 > EMA200, EMA50 slope positive.
   Quality: EMA20 > EMA50, RSI 50–70. RS 1M/3M/6M vs the index.
4. **Breakout** — confirmed box, close above top, margin ≥ 0.5%, volume ≥ 1.5× the
   previous 20 sessions, CLV ≥ 0.65, gap > 3% flagged for manual review (no auto BUY),
   positive RS, fresh box, no active position. Premature breakouts become `MISSED_BREAKOUT`.
5. **Levels** — reference entry = breakout close (next session open shown when
   available); initial SL = box bottom − 0.2 × ATR14; risk classes (<3 / 3–5 / 5–7 / >7);
   target = top + (top − bottom); projected R:R with its own bands.
6. **Trade management** — new confirmed boxes can only *raise* the stop; exits follow
   stop → failed breakout (close below original top) → optional EMA50; gap-down stops
   are recorded at the open. Full `BUY → RAISE_SL → EXIT` history with MFE/MAE.
7. **Score** — RS 25, trend 20, breakout 15, box 15, 52-week proximity 10, R:R 10,
   freshness 5. Failed mandatory filters override the score to "Not recommended".
8. **Dashboard** — Recommended Buys, Breakout Watchlist, Active Trade References,
   Failed Breakouts, Box Explorer, Stock Detail (candles, boxes, EMAs, volume, entry,
   stops, target, markers, 3M/6M/1Y/2Y ranges).

## Offline / custom data

`node scan.js --offline=<file.json> --limit=N --no-build` accepts a JSON map of
`symbol -> [candles]` for testing without network access.

## Configuration

Edit `lib/config.js` or pass overrides, e.g.:

```js
detectBoxes(candles, { config: { minBreakoutMarginPct: 1, maxBoxHeightPct: 12 } });
```

Key defaults: `confirmBars 3`, `minBoxDuration 10`, `maxBoxHeightPct 15`,
`volumeRatio 1.5`, `minClv 0.65`, `atrStopMult 0.2`, `maxRecommendedRiskPct 7`,
`minRecommendedRR 1.5`, `gapReviewPct 3`.
