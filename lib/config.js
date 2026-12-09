/**
 * DarvasBoxGPT — central configuration.
 *
 * Every threshold used by the scanner lives here so the whole system can be
 * tuned without touching the engine. Defaults follow the shared implementation
 * guide (technical-only, NIFTY 500, daily timeframe).
 */
'use strict';

const DEFAULT_CONFIG = Object.freeze({
  // ---- Phase 1: universe / data -------------------------------------------
  index: '500',                 // '500' | '250' | '200'
  minHistory: 260,              // >= 1y + EMA200 warm-up
  minAvgTradedValue: 1e7,       // ₹1 Cr minimum average daily traded value
  maxDataAgeDays: 4,            // beyond this => DATA_STALE
  confirmBars: 3,               // sessions used to confirm a top or bottom

  // ---- Phase 2: box quality ------------------------------------------------
  maxBoxHeightPct: 15,          // (top-bottom)/top * 100
  minBoxDuration: 10,           // sessions between top and bottom formation
  preferAtrContraction: true,   // ATR at bottom < ATR at top (soft preference)
  requireAtrContraction: false, // hard filter when true

  // ---- Phase 3: trend / relative strength ---------------------------------
  emaFast: 20,
  emaMid: 50,
  emaSlow: 200,
  atrPeriod: 14,
  rsiPeriod: 14,
  slopeLookback: 10,            // EMA50 slope measured over N sessions
  rsiPreferredMin: 50,
  rsiPreferredMax: 70,

  // ---- Phase 4: breakout ---------------------------------------------------
  minBreakoutMarginPct: 0.5,
  volumeRatio: 1.5,
  volumeLookback: 20,           // previous sessions, breakout day excluded
  minClv: 0.65,                 // Close Location Value
  gapReviewPct: 3,              // gaps above this need manual review
  gapBlocksBuy: true,           // do not auto-classify large-gap breakouts as BUY
  requirePositiveRs: true,

  // ---- Phase 5: entry / risk ----------------------------------------------
  atrStopMult: 0.2,             // SL = boxBottom - 0.2 * ATR14
  riskBands: Object.freeze({ low: 3, moderate: 5, high: 7 }), // > 7 => avoid
  maxRecommendedRiskPct: 7,
  minRecommendedRR: 1.5,
  rrBands: Object.freeze({ unattractive: 1, weak: 1.5, acceptable: 2 }),

  // ---- Phase 6: trailing stop / exits -------------------------------------
  // Single exit mechanism: the trailing stop (box bottom - 0.2 x ATR14, raised
  // only by new confirmed boxes). No close-below-box-top or EMA50 exits.

  // ---- Phase 7: buy score --------------------------------------------------
  scoreCategories: Object.freeze([
    { min: 80, label: 'High-quality opportunity' },
    { min: 70, label: 'Good opportunity' },
    { min: 60, label: 'Watchlist' },
    { min: 0,  label: 'Not recommended' },
  ]),

  // ---- Phase 9: automation -------------------------------------------------
  stateFile: 'state.json',
  outputFile: 'darvas.json',
  templateFile: 'template.html',
});

function resolveConfig(overrides = {}) {
  return { ...DEFAULT_CONFIG, ...overrides };
}

module.exports = { DEFAULT_CONFIG, resolveConfig };
