# Detailed Implementation Guide — Darvas Box Strategy (Technical Only)

*Source: shared ChatGPT conversation (URL supplied by the project owner). This is the
specification DarvasBoxGPT implements.*

The solution is a **Darvas Box Scanner and Trade Reference Dashboard for NIFTY 500**.

It will not execute trades, connect to a broker for order placement, or perform
fundamental screening. Its sole purpose is to:

1. Identify Darvas boxes.
2. Detect potential breakouts.
3. Evaluate breakout strength.
4. Calculate entry, stop-loss and target levels.
5. Track trailing stop-loss levels.
6. Rank potential trading opportunities.
7. Provide all information needed to execute trades manually on another platform.

Retain the existing JavaScript architecture and implement the following steps.

## Phase 1 — Data collection and preparation

### Step 1. Define the universe
- Default universe: NIFTY 500. Optional: NIFTY 250 and NIFTY 200.
- Exclude stocks with insufficient historical data.
- Exclude suspended stocks and stocks with unreliable data.
- Include a minimum liquidity filter.

### Step 2. Fetch historical OHLCV data
Fetch at least 1 year of daily data for every stock.

| Field | Description |
|---|---|
| Date | Trading date |
| Open | Opening price |
| High | Highest price |
| Low | Lowest price |
| Close | Closing price |
| Volume | Traded quantity |

Use consistently adjusted OHLC data and validate corporate actions.

| Indicator | Period |
|---|---|
| EMA | 20 |
| EMA | 50 |
| EMA | 200 |
| ATR | 14 |
| RSI | 14 |
| Average volume | 20 |
| 52-week high | 252 sessions |
| Return | 1 month |
| Return | 3 months |
| Return | 6 months |

**Important implementation rules:** all calculations chronological; do not use
incomplete daily candles; use sufficient warm-up history for EMA200; handle missing
candles and abnormal volume; store the last successful scan date.

## Phase 2 — Darvas box detection

### Step 3. Identify potential box tops
Implement chronological detection.

1. Identify a new high.
2. Store it as `pendingTop`.
3. Wait for three completed trading sessions.
4. If no higher high occurs, confirm the top.
5. If a higher high occurs, reset the candidate.

| Day | High | Status |
|---|---|---|
| 1 | 500 | Candidate |
| 2 | 493 | Waiting |
| 3 | 496 | Waiting |
| 4 | 490 | Confirmed |

Box top = ₹500. Store the actual top date and the confirmation date separately.

### Step 4. Identify potential box bottoms
After confirming the top:

1. Track the lowest low.
2. Update the candidate whenever a lower low appears.
3. Wait for three completed sessions without a lower low.
4. Confirm the bottom.
5. Mark the box as `CONFIRMED`.

| Day | Low | Status |
|---|---|---|
| 5 | 485 | Candidate |
| 6 | 480 | New candidate |
| 7 | 482 | Waiting |
| 8 | 481 | Waiting |
| 9 | 484 | Confirmed |

Box bottom = ₹480. The confirmed box is ready for breakout monitoring.

### Step 5. Calculate box-quality metrics

**A. Box height**

`Height% = (Top − Bottom) / Top × 100` — condition: `HeightPct ≤ 15%`

**B. Box duration** — number of sessions between the top and bottom formation.
Recommended initial filter: minimum 10 sessions.

**C. ATR contraction** — compare ATR at bottom confirmation with ATR at top
confirmation. Prefer `ATR_bottom < ATR_top`.

**D. Box stability** — record whether price violated either boundary during formation.

Store: box top, box bottom, height percentage, duration, ATR ratio, top confirmation
date, bottom confirmation date, current status.

### Step 6. Manage consecutive boxes
A stock can create multiple boxes during a sustained bullish trend. The system must
maintain historical boxes, identify the latest valid box, mark upward and downward
breakouts, prevent old boxes from generating duplicate signals, and track which box
is associated with each BUY signal.

| Status | Meaning |
|---|---|
| FORMING | Box top/bottom not fully confirmed |
| CONFIRMED | Valid box awaiting breakout |
| BROKEN_UP | Price broke above box |
| BROKEN_DOWN | Price broke below box |
| INVALIDATED | Box no longer valid |
| TRADED | Already associated with a BUY signal |

## Phase 3 — Trend and momentum analysis

### Step 7. Apply trend filters

| Indicator | Condition |
|---|---|
| Closing price | Above EMA200 |
| EMA50 | Above EMA200 |
| EMA50 slope | Positive |
| EMA20 | Above EMA50 |
| RSI14 | Preferably 50–70 |

Mandatory conditions: price above EMA200; EMA50 above EMA200; EMA50 slope positive.
Treat EMA20 and RSI as additional quality indicators rather than absolute rejection
conditions.

### Step 8. Calculate relative strength

`RS_3M = StockReturn_3M − IndexReturn_3M`

Calculate RS 1M, RS 3M, RS 6M. Preferred condition: positive relative strength over
all three periods. Display these values in the dashboard.

## Phase 4 — Breakout identification

### Step 9. Define the breakout conditions

A BUY signal is generated only when:

| Condition | Requirement |
|---|---|
| Box status | CONFIRMED |
| Closing price | Above box top |
| Breakout margin | At least 0.5% |
| Volume | At least 1.5× 20-day average |
| Price | Above EMA200 |
| EMA50 | Above EMA200 |
| EMA50 slope | Positive |
| Relative strength | Positive |

`Breakout margin = (Close − BoxTop) / BoxTop × 100`

`VolumeRatio = BreakoutDayVolume / AverageVolume_Previous20Days`

Exclude the breakout day's volume from the average.

### Step 10. Evaluate breakout candle quality

Add Close Location Value: `CLV = (Close − Low) / (High − Low)`, recommended `CLV ≥ 0.65`.

Opening gap: `Gap% = (Open − PreviousClose) / PreviousClose × 100`. Flag breakouts
with gaps above 3% for manual review. Do not automatically classify a gap as a BUY opportunity.

### Step 11. Prevent false and duplicate breakouts
- No BUY before bottom confirmation.
- No BUY based on intraday high alone.
- No BUY if the closing price is below the box top.
- No duplicate BUY from the same box.
- No new BUY while the same stock has an active tracked position.
- If a breakout happens before the box is fully confirmed, record `MISSED_BREAKOUT`.
- A fresh box must form before a new opportunity can be generated after a failed breakout.

## Phase 5 — Entry, stop-loss and target calculation

### Step 12. Calculate entry price
`Entry Reference Price = Breakout Day Close`. Also display the next trading
session's opening price when available. Clearly distinguish signal price, indicative
entry price and actual manually executed price. Do not assume the breakout-day close
is executable after the signal is confirmed.

### Step 13. Calculate initial stop-loss
`SL = BoxBottom − (0.2 × ATR14)`

Example: box bottom ₹470, ATR14 ₹10 → initial SL ₹468. Also display the original
box bottom as the structural invalidation level.

### Step 14. Calculate risk percentage
`Risk% = (Entry − SL) / Entry × 100`

| Risk distance | Classification |
|---|---|
| Below 3% | Low |
| 3–5% | Moderate |
| 5–7% | High |
| Above 7% | Avoid / review |

Exclude trades with risk above 7% from Recommended Buys. These categories describe
stop distance, not probability of loss.

### Step 15. Calculate the measured-move target
`Target = BoxTop + (BoxTop − BoxBottom)` (example: 500 + 30 = 530). Display as an
informational level; do not automatically exit when reached.

### Step 16. Calculate projected risk/reward
`RR = (Target − Entry) / (Entry − SL)`

| Projected R:R | Classification |
|---|---|
| Below 1 | Unattractive |
| 1–1.5 | Weak |
| 1.5–2 | Acceptable |
| Above 2 | Attractive |

Only include trades with projected R:R ≥ 1.5 in Recommended Buys.

### Step 17. Add a position-sizing calculator (reference only)
Inputs: available capital, risk percentage, entry reference price, stop-loss.

`RiskCapital = Capital × Risk%`; `Quantity = RiskCapital / (Entry − SL)`

Allow manual modification of entry and stop. Display maximum intended loss, risk per
share, quantity, required investment, capital utilization. Do not connect to order placement.

## Phase 6 — Trailing stop management

### Step 18. Raise the stop using new confirmed boxes

Example: entry ₹500, initial SL ₹468, new box top ₹550, bottom ₹520, ATR ₹12 →
new SL = 520 − (0.2 × 12) = ₹517.60, above ₹468, so the stop can be raised.

Rules: only confirmed new boxes can raise SL; new SL must be higher; never reduce SL;
never use an incomplete box; check whether the existing stop has already been breached;
record every modification with date and reason.

### Step 19. Define exit conditions

| Priority | Trigger | Action |
|---|---|---|
| 1 | Intraday low touches SL | EXIT |
| 2 | Closing price below original breakout box top | EXIT |
| 3 | Optional close below EMA50 | EXIT |

For gap-down stop breaches, show a realistic estimated exit price based on the
opening price, rather than assuming execution at the old stop. Keep the failed-breakout
exit enabled.

### Step 20. Maintain trade history
For each BUY signal preserve `BUY → RAISE_SL → RAISE_SL → EXIT`. Store original box,
entry reference price, initial SL, every subsequent SL, exit price, exit date, exit
reason, maximum favourable movement and maximum adverse movement. This is a reference
and observation journal, not a broker trade book.

## Phase 7 — Buy scoring and ranking

### Step 21. Implement a 100-point Buy Score

| Component | Weight |
|---|---|
| Relative strength | 25 |
| Trend alignment | 20 |
| Breakout quality | 15 |
| Box quality | 15 |
| 52-week high proximity | 10 |
| Projected risk/reward | 10 |
| Freshness | 5 |
| **Total** | **100** |

Each component has a clearly defined formula, minimum and maximum score.

| Score | Category |
|---|---|
| 80–100 | High-quality opportunity |
| 70–79 | Good opportunity |
| 60–69 | Watchlist |
| Below 60 | Not recommended |

A failed mandatory breakout or risk filter must override the score.

## Phase 8 — Dashboard

### Step 22. Create six dashboard sections

**Darvas Box Reference Dashboard** — stocks scanned, BUY signals, confirmed boxes,
active tracked trades.

1. **Recommended Buys** — all stocks passing mandatory technical filters, ranked by Buy Score.
2. **Breakout Watchlist** — confirmed boxes waiting for breakout.
3. **Active Trade References** — entry, current price, initial SL, current SL, target, unrealized reference P&L.
4. **Failed Breakouts** — historical BUY signals that subsequently failed.
5. **Box Explorer** — all forming and confirmed boxes, including historical boundaries.
6. **Stock Detail** — complete indicators, box chart, entry levels, trailing-stop history, signal explanation.

### Step 23. Recommended Buys table

| Category | Fields |
|---|---|
| Stock | Symbol, company, sector |
| Trend | EMA20, EMA50, EMA200, RSI |
| Relative strength | RS 1M, RS 3M, RS 6M |
| Box | Top, bottom, height, duration |
| Breakout | Close, margin, volume ratio, CLV |
| Entry | Reference entry price |
| Risk | Initial SL, risk % |
| Reward | Target, projected R:R |
| Ranking | Buy Score |

Allow filtering and sorting by all important fields.

### Step 24. Create a detailed stock chart
Every stock-detail page shows candlesticks, confirmed boxes, box top/bottom, breakout
date and price, initial stop, current trailing stop, measured target, EMA20/50/200,
volume bars, and entry/exit markers. Add a date-range selector: 3M, 6M, 1Y, 2Y.

## Phase 9 — Daily operation

### Step 25. Automate the daily scanning process
Run the scanner after market close once daily candles are complete.

1. Fetch latest OHLCV for NIFTY 500.
2. Validate and update indicators.
3. Update all pending and confirmed boxes.
4. Evaluate existing tracked positions and trailing stops.
5. Identify new breakouts.
6. Calculate entry, SL, target and projected R:R.
7. Calculate Buy Scores and rank candidates.
8. Update dashboard and signal history.

Maintain persistent state so restarting the scanner does not lose box history,
tracked positions or previous signals.

## Phase 10 — Reliability and validation

### Step 26. Test all operational edge cases

| Scenario | Expected behaviour |
|---|---|
| New high during top confirmation | Reset pending top |
| New low during bottom confirmation | Reset pending bottom |
| Breakout before box confirmation | Record missed breakout |
| Close below box bottom | Invalidate box |
| Breakout without volume | No BUY |
| Price above top but close below top | No BUY |
| Stop breached intraday | Mark EXIT |
| Gap below stop | Show realistic estimated exit |
| New box forms | Evaluate trailing SL |
| Existing stop breached | Do not raise stop |
| Repeated daily scan | No duplicate signals |
| Missing OHLCV | Flag data issue |
| Stock symbol changes | Preserve historical identity |

Also add a data timestamp and a clear `DATA_STALE` status whenever the latest
completed session is unavailable.

## Final implementation roadmap

| Release | Implementation | Deliverable |
|---|---|---|
| V1 | Data + box detector | Reliable box identification |
| V2 | Trend + relative strength | Technical screening |
| V3 | Breakout + risk calculations | BUY reference signals |
| V4 | Trailing SL + exits | Trade-management reference |
| V5 | Scoring + dashboard | Ranked opportunities |
| V6 | Charts + history + automation | Complete reference system |

### Important design decisions
- No fundamental screening.
- No broker integration or order execution.
- No automatic BUY/SELL placement.
- No intraday trading signals; daily timeframe only.
- No averaging down or pyramiding.
- No automatic target-based exits.
- All BUY/EXIT signals must have an explanation.
- All calculated levels must be visible and exportable.

Make the Stock Detail page the most important part of the application: the scanner
tells you which stocks deserve attention; the detailed chart and trade-reference
levels tell you whether the opportunity is actionable.

The final system functions as a daily **Darvas Box research, screening and
trade-planning tool**, with the user retaining complete control over actual trading
decisions.
