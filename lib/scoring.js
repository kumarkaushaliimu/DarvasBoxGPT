/**
 * Phase 7 — 100-point Buy Score and ranking.
 *
 * Every component has an explicit formula, floor and ceiling. A failed
 * mandatory filter overrides the numeric score (the guide is firm on this).
 */
'use strict';

const { resolveConfig } = require('./config');

const cap = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function categoryFor(score, cfg) {
  return (cfg.scoreCategories || resolveConfig().scoreCategories)
    .find(c => score >= c.min).label;
}

/**
 * @param {object} s enriched stock result (see lib/scanner.js)
 * @returns {{score:number, category:string, parts:object, mandatory:object,
 *            passMandatory:boolean, recommended:boolean, explanation:string}}
 */
function scoreBuy(s, overrides = {}) {
  const cfg = resolveConfig(overrides);
  const rs = s.rs || {};
  const box = s.box || s.activeBox || s.tradedBox || {};
  const trend = s.trend || {};
  const ind = s.indicators || {};
  const parts = {};

  // 1. Relative strength — 25. Average of 1M/3M/6M vs the index; +10% = full.
  const rsVals = [rs.m1, rs.m3, rs.m6].filter(v => v != null);
  const avgRs = rsVals.length ? rsVals.reduce((a, b) => a + b, 0) / rsVals.length : 0;
  parts.relativeStrength = cap(avgRs * 2.5, 0, 25);

  // 2. Trend alignment — 20. Five checks worth 4 points each; RSI is a
  //    quality point, not an absolute rejection condition.
  const rsi = s.rsi ?? ind.rsi;
  parts.trendAlignment =
    (trend.above200 ? 4 : 0) +
    (trend.ema50Above200 ? 4 : 0) +
    (trend.ema50SlopeUp ? 4 : 0) +
    (trend.ema20Above50 ? 4 : 0) +
    (rsi != null && rsi >= cfg.rsiPreferredMin && rsi <= cfg.rsiPreferredMax ? 4 : 0);

  // 3. Breakout quality — 15. Volume (7.5) + close location value (7.5).
  const vol = s.volumeRatio ?? 0;
  const clvVal = s.clv ?? 0;
  parts.breakoutQuality =
    cap((vol - cfg.volumeRatio) / 2 * 7.5, 0, 7.5) +
    cap((clvVal - cfg.minClv) / 0.35 * 7.5, 0, 7.5);

  // 4. Box quality — 15. Tighter box, longer duration, ATR contraction.
  const hp = box.heightPct ?? cfg.maxBoxHeightPct;
  const dur = box.duration ?? 0;
  const atrRatio = box.atrRatio ?? 1.5;
  parts.boxQuality =
    cap((cfg.maxBoxHeightPct - hp) / cfg.maxBoxHeightPct * 5, 0, 5) +
    cap(dur / 20 * 5, 0, 5) +
    cap(atrRatio < 1 ? 5 : (1.5 - atrRatio) / 0.5 * 5, 0, 5);

  // 5. 52-week high proximity — 10. At the high = 10, 10% below = 0.
  const nearHigh = s.nearHigh ?? ind.nearHigh ?? -10;
  parts.highProximity = cap((nearHigh + 10) / 10 * 10, 0, 10);

  // 6. Projected risk/reward — 10. RR 3.0 = full marks.
  parts.projectedRR = cap((s.projectedRR ?? 0) / 3 * 10, 0, 10);

  // 7. Freshness — 5. Signal today = 5, 14 days old = 0.
  const age = s.signalAgeDays ?? 14;
  parts.freshness = cap((14 - age) / 14 * 5, 0, 5);

  const score = Math.round(Object.values(parts).reduce((a, b) => a + b, 0));

  // Mandatory filters — any failure makes the name "Not recommended".
  const mandatory = {
    confirmedBreakout: s.breakoutConfirmed === true,
    positiveRs: rs.m3 != null ? rs.m3 > 0 : false,
    riskWithinLimit: s.riskPct != null ? s.riskPct <= cfg.maxRecommendedRiskPct : false,
    rrAtLeastMin: s.projectedRR != null ? s.projectedRR >= cfg.minRecommendedRR : false,
    noGapReview: s.gapReview !== true,
    trendFilters: !!(trend.above200 && trend.ema50Above200 && trend.ema50SlopeUp),
  };
  const passMandatory = Object.values(mandatory).every(Boolean);
  const category = passMandatory ? categoryFor(score, cfg) : 'Not recommended';
  const explanation = passMandatory
    ? `Score ${score}/100: ${category}. Mandatory breakout, trend, RS, risk and R:R filters all passed.`
    : `Mandatory filter failed (${Object.entries(mandatory).filter(([, v]) => !v).map(([k]) => k).join(', ')}); ` +
      `score overridden to "Not recommended" despite ${score}/100.`;

  return { score, category, parts, mandatory, passMandatory, recommended: passMandatory, explanation };
}

module.exports = { scoreBuy, categoryFor };
