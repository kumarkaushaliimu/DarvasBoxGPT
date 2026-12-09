/**
 * Phase 10 — reliability and validation.
 * Run with: npm test
 */
'use strict';

const assert = require('assert');
const { detectBoxes } = require('../lib/box-detector');
const { validateCandles, isCompletedSession } = require('../lib/data');
const { isStale } = require('../lib/scanner');
const { scoreBuy } = require('../lib/scoring');
const { initialState, mergeState, upsertById } = require('../lib/state');
const { clv, gapPct, emaSeries, atrSeries, averageVolume } = require('../lib/indicators');

const BENCH = { ret1m: 0, ret3m: 0, ret6m: 0 };
const OPTS = { symbol: 'TEST', benchmark: BENCH, minBoxDuration: 10, maxBoxHeightPct: 15 };

let day = 0;
const nextDate = () => {
  const d = new Date(Date.UTC(2025, 0, 1) + day++ * 86400000);
  return d.toISOString().slice(0, 10);
};
function push(c, o, h, l, close, v = 1000) {
  c.push({ date: nextDate(), open: o, high: h, low: l, close, volume: v });
}

/**
 * Build a long, rising warm-up followed by a controlled box and breakout.
 * Overrides let each edge case perturb one detail.
 */
function boxSeries(o = {}) {
  const c = [];
  const top = o.top ?? 500;
  const bottom = o.bottom ?? 470;
  for (let i = 0; i < 250; i++) {
    const p = 300 + i * 0.76;
    push(c, p - 1, p + 4, p - 4, p, 1000);
  }
  push(c, 496, top, 492, 497);                       // candidate top
  for (let k = 0; k < 3; k++) push(c, 495 - k, top - 2 - k, 490 - k, 494 - k);
  const steps = 15;
  for (let k = 0; k < steps; k++) {
    const low = 490 - k * ((490 - bottom) / (steps - 1));
    push(c, 490 - k, 496, low, 488 - k * 0.8);       // descending lows
  }
  for (let k = 0; k < 3; k++) push(c, 475 + k, 490, bottom + 2 + k, 476 + k);
  // Breakout day: close near the high, volume 3x the 20-day average.
  const bk = o.breakout || {};
  if (!o.noBreakout) push(c, bk.open ?? 479, bk.high ?? 508, bk.low ?? 499, bk.close ?? 506, bk.volume ?? 3000);
  if (o.tail) for (const t of o.tail) push(c, t.open ?? t.close, t.high ?? t.close + 2, t.low ?? t.close - 2, t.close, t.volume ?? 1000);
  return c;
}

const buys = r => r.signals.filter(s => s.type === 'BUY');
const exits = r => r.signals.filter(s => s.type === 'EXIT');
const raises = r => r.signals.filter(s => s.type === 'RAISE_SL');
const confirmed = r => r.boxes.filter(b => b.status === 'CONFIRMED');

// --- 1. Worked example -------------------------------------------------------
{
  day = 0;
  const r = detectBoxes(boxSeries(), OPTS);
  const box = r.boxes.find(b => b.top === 500 && b.bottom != null);
  assert.ok(box, 'box 500 / bottom exists');
  assert.strictEqual(buys(r).length, 1, 'exactly one BUY');
  assert.strictEqual(buys(r)[0].price, 506);
  assert.ok(r.position, 'position open');
  assert.ok(box.duration >= 10, 'duration >= 10 sessions');
  console.log('PASS  worked example: confirmed box + single breakout BUY');
}

// --- 2. New high during top confirmation resets pending top -----------------
{
  day = 0;
  const c = [];
  for (let i = 0; i < 250; i++) { const p = 300 + i * 0.7; push(c, p - 1, p + 4, p - 4, p); }
  push(c, 495, 500, 492, 497);       // first candidate 500
  push(c, 500, 512, 498, 510);       // higher high before confirmation
  push(c, 508, 511, 503, 507);
  push(c, 505, 509, 500, 504);
  for (let k = 0; k < 4; k++) push(c, 503 + k, 508 - k, 502 + k, 504 + k);
  const r = detectBoxes(c, { ...OPTS, minBoxDuration: 0 });
  const tops = confirmed(r).map(b => b.top);
  assert.ok(tops.includes(512), 'higher high became the confirmed top: ' + tops);
  console.log('PASS  new high during top confirmation resets pending top');
}

// --- 3. New low during bottom confirmation resets pending bottom ------------
{
  day = 0;
  const c = [];
  for (let i = 0; i < 250; i++) { const p = 300 + i * 0.7; push(c, p - 1, p + 4, p - 4, p); }
  push(c, 495, 500, 492, 497);
  for (let k = 0; k < 3; k++) push(c, 494 - k, 499 - k, 490 - k, 493 - k);
  push(c, 490, 496, 480, 485);       // lowest low 480
  push(c, 485, 495, 472, 480);       // even lower low before confirmation
  push(c, 480, 494, 478, 482);
  push(c, 482, 492, 480, 484);
  for (let k = 0; k < 3; k++) push(c, 482 + k, 490 - k, 480 + k, 484 + k);
  const r = detectBoxes(c, { ...OPTS, minBoxDuration: 0 });
  const box = confirmed(r)[0];
  assert.ok(box && box.bottom === 472, 'lower low became the confirmed bottom');
  console.log('PASS  new low during bottom confirmation resets pending bottom');
}

// --- 4. Breakout before bottom confirmation => MISSED_BREAKOUT ---------------
{
  day = 0;
  const c = [];
  for (let i = 0; i < 250; i++) { const p = 300 + i * 0.7; push(c, p - 1, p + 4, p - 4, p); }
  push(c, 496, 500, 492, 497);
  push(c, 495, 499, 490, 494);
  push(c, 493, 498, 488, 492);
  push(c, 492, 497, 486, 491);       // third confirming session -> top confirmed
  push(c, 498, 510, 496, 508, 3000); // close above 500 before bottom confirmed
  const r = detectBoxes(c, OPTS);
  assert.ok(r.signals.some(s => s.type === 'MISSED_BREAKOUT'), 'MISSED_BREAKOUT recorded');
  assert.strictEqual(buys(r).length, 0, 'no BUY');
  console.log('PASS  premature breakout recorded as MISSED_BREAKOUT, no BUY');
}

// --- 5. Close below box bottom invalidates the box --------------------------
{
  day = 0;
  const c = boxSeries({ noBreakout: true, tail: [{ open: 470, high: 475, low: 462, close: 466 }] });
  const r = detectBoxes(c, OPTS);
  assert.ok(r.boxes.some(b => b.status === 'INVALIDATED'), 'box invalidated');
  console.log('PASS  close below box bottom invalidates box');
}

// --- 6. Breakout without volume => no BUY -----------------------------------
{
  day = 0;
  const r = detectBoxes(boxSeries({ breakout: { volume: 900 } }), OPTS);
  assert.strictEqual(buys(r).length, 0, 'no BUY without 1.5x volume');
  const rej = r.signals.find(s => s.type === 'BREAKOUT_REJECTED');
  assert.ok(rej && rej.failedChecks.includes('volume'), 'volume check flagged');
  console.log('PASS  breakout without volume rejected');
}

// --- 7. Intraday high above top but close below => no BUY -------------------
{
  day = 0;
  const r = detectBoxes(boxSeries({ breakout: { high: 512, close: 498, low: 492 } }), OPTS);
  assert.strictEqual(buys(r).length, 0, 'no BUY when close is below top');
  console.log('PASS  intraday high alone does not trigger BUY');
}

// --- 8. CLV below 0.65 => no BUY --------------------------------------------
{
  day = 0;
  const r = detectBoxes(boxSeries({ breakout: { high: 520, low: 499, close: 501 } }), OPTS);
  assert.strictEqual(buys(r).length, 0, 'weak close location rejected');
  console.log('PASS  CLV filter rejects weak breakout candle');
}

// --- 9. Gap above 3% flagged for manual review ------------------------------
{
  day = 0;
  const r = detectBoxes(boxSeries({ breakout: { open: 530, high: 536, low: 525, close: 534 } }), OPTS);
  assert.strictEqual(buys(r).length, 0, 'large gap not auto-classified as BUY');
  const rej = r.signals.find(s => s.type === 'BREAKOUT_REJECTED');
  assert.ok(rej && rej.failedChecks.includes('gap'), 'gap check flagged');
  console.log('PASS  >3% gap requires manual review (no auto BUY)');
}

// --- 10. Stop breached intraday => EXIT -------------------------------------
{
  day = 0;
  const c = boxSeries({ tail: [{ open: 490, high: 495, low: 450, close: 470 }] });
  const r = detectBoxes(c, OPTS);
  const e = exits(r)[0];
  assert.ok(e, 'EXIT emitted');
  assert.ok(/Stop triggered|Stop breached/.test(e.reason), 'stop reason: ' + e.reason);
  assert.strictEqual(r.position, null, 'position closed');
  console.log('PASS  intraday stop breach exits at the stop');
}

// --- 11. Gap below stop => realistic exit at the open -----------------------
{
  day = 0;
  const c = boxSeries({ tail: [{ open: 450, high: 455, low: 444, close: 448 }] });
  const r = detectBoxes(c, OPTS);
  const e = exits(r)[0];
  assert.ok(e && e.gapDown === true, 'gap-down flag set');
  assert.strictEqual(e.price, 450, 'exit recorded at the open, not the old stop');
  console.log('PASS  gap below stop exits realistically at the open');
}

// --- 12. New confirmed box raises the trailing stop -------------------------
{
  day = 0;
  const tail = [
    { open: 507, high: 520, low: 505, close: 518 },
    { open: 517, high: 519, low: 512, close: 516 },
    { open: 516, high: 518, low: 511, close: 515 },
    { open: 515, high: 517, low: 510, close: 514 }, // top 520 confirmed
  ];
  for (let k = 0; k < 12; k++) tail.push({
    open: 512 - k * 0.7, high: 517 - k * 0.5, low: 512 - k, close: 512 - k * 0.7,
  }); // lowest low 501, 12 sessions after the top; closes stay above box top 500
  for (let k = 0; k < 3; k++) tail.push({
    open: 503 + k, high: 508 + k, low: 503 + k, close: 505 + k,
  }); // bottom confirmed
  tail.push({ open: 510, high: 515, low: 508, close: 512 }); // trailing-stop check
  const r = detectBoxes(boxSeries({ tail }), OPTS);
  const rr = raises(r);
  assert.ok(rr.length >= 1, 'at least one RAISE_SL');
  assert.ok(rr[0].newSL > buys(r)[0].initialSL, 'stop raised above initial');
  assert.ok(rr[0].newSL <= r.trailingSL, 'trailing stop never reduced');
  console.log('PASS  new confirmed box raises trailing stop');
}

// --- 13. Existing stop breached => do not raise -----------------------------
{
  day = 0;
  const tail = [{ open: 450, high: 455, low: 444, close: 448 }];
  const r = detectBoxes(boxSeries({ tail }), OPTS);
  assert.strictEqual(raises(r).length, 0, 'no stop raise after breach');
  assert.ok(exits(r).length >= 1, 'position exited');
  console.log('PASS  breached stop is never raised');
}

// --- 14. Repeated scans are idempotent --------------------------------------
{
  day = 0;
  const c = boxSeries();
  const a = detectBoxes(c, OPTS);
  const b = detectBoxes(c, OPTS);
  assert.deepStrictEqual(a.signals.map(s => s.id), b.signals.map(s => s.id), 'identical signal ids');
  assert.strictEqual(upsertById(a.signals, b.signals).length, a.signals.length, 'no duplicates');
  console.log('PASS  repeated daily scan produces no duplicate signals');
}

// --- 15. Missing / invalid OHLCV is flagged ---------------------------------
{
  const bad = [
    { date: '2025-01-01', open: 10, high: 12, low: 9, close: 11, volume: 100 },
    { date: '2025-01-02', open: 11, high: 9, low: 12, close: 11, volume: 100 }, // abnormal
    { date: '2025-01-04', open: 11, high: 12, low: 10, close: 11, volume: 100 }, // weekend
  ];
  const v = validateCandles(bad, { minHistory: 1 }, new Date('2025-01-05T00:00:00Z'));
  assert.strictEqual(v.candles.length, 1, 'only the valid session survives');
  assert.ok(v.issues.some(i => /abnormal/.test(i)), 'abnormal row flagged');
  assert.ok(v.issues.some(i => /incomplete/.test(i)), 'weekend flagged');
  assert.strictEqual(isCompletedSession('2025-01-06', new Date('2025-01-06T09:00:00Z')), false, 'intraday session incomplete');
  console.log('PASS  missing / abnormal / incomplete data flagged');
}

// --- 16. Symbol identity preserved across scans -----------------------------
{
  const s = initialState();
  const box = { id: 'TEST:B1', symbol: 'TEST', top: 500, bottom: 470, status: 'TRADED' };
  const next = mergeState(s, { symbols: { TEST: { boxes: [box], signals: [], trades: [] } } }, { lastScanDate: '2025-01-01' });
  const again = mergeState(next, { symbols: { TEST: { boxes: [{ ...box, status: 'BROKEN_DOWN' }], signals: [], trades: [] } } }, {});
  assert.strictEqual(again.symbols.TEST.boxes.length, 1, 'box history not duplicated after symbol data refresh');
  console.log('PASS  historical identity preserved across scans');
}

// --- 17. DATA_STALE status ---------------------------------------------------
{
  assert.strictEqual(isStale('2020-01-01', 4), true);
  assert.strictEqual(isStale(new Date().toISOString().slice(0, 10), 4), false);
  console.log('PASS  DATA_STALE detected for outdated sessions');
}

// --- 18. Scoring formulas and mandatory override ----------------------------
{
  const good = {
    rs: { m1: 8, m3: 10, m6: 6 },
    trend: { above200: true, ema50Above200: true, ema50SlopeUp: true, ema20Above50: true },
    indicators: { rsi: 62, nearHigh: 0 },
    volumeRatio: 3, clv: 0.9,
    box: { heightPct: 6, duration: 15, atrRatio: 0.8 },
    projectedRR: 3, signalAgeDays: 2,
    breakoutConfirmed: true, riskPct: 4, gapReview: false,
  };
  const score = scoreBuy(good);
  const sum = Object.values(score.parts).reduce((a, b) => a + b, 0);
  assert.strictEqual(score.score, Math.round(sum));
  assert.ok(score.score >= 80 && score.category === 'High-quality opportunity', JSON.stringify(score.parts));
  const bad = { ...good, riskPct: 9, projectedRR: 1 };
  const overridden = scoreBuy(bad);
  assert.strictEqual(overridden.category, 'Not recommended', 'mandatory filters override score');
  console.log('PASS  100-point scoring and mandatory override');
}

// --- 19. Indicator helpers --------------------------------------------------
{
  const c = boxSeries();
  const closes = c.map(x => x.close);
  assert.ok(emaSeries(closes, 50).at(-1) > emaSeries(closes, 50)[60]);
  assert.ok(atrSeries(c, 14).at(-1) > 0);
  assert.strictEqual(averageVolume(c, c.length - 1, 20), 1000);
  assert.ok(clv({ high: 10, low: 8, close: 9.5 }) === 0.75);
  assert.strictEqual(gapPct(c, c.length - 1) > 0, true);
  console.log('PASS  chronological indicator helpers');
}

console.log('\nAll DarvasBoxGPT validation tests passed.');
