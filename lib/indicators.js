/**
 * Chronological technical indicators for DarvasBoxGPT.
 *
 * Design rules (from the guide):
 *  - every series is computed left-to-right, using only information available
 *    at that candle (no look-ahead);
 *  - values before the warm-up window are null, never zero-filled;
 *  - an "average volume at i" always EXCLUDES candle i.
 */
'use strict';

const avg = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const last = a => (a.length ? a[a.length - 1] : null);

function smaSeries(values, period) {
  const out = new Array(values.length).fill(null);
  if (period < 1) return out;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

function emaSeries(values, period) {
  const out = new Array(values.length).fill(null);
  if (values.length < period || period < 1) return out;
  const k = 2 / (period + 1);
  let seed = 0;
  for (let i = 0; i < period; i++) seed += values[i];
  let e = seed / period;
  out[period - 1] = e;
  for (let i = period; i < values.length; i++) {
    e = values[i] * k + e * (1 - k);
    out[i] = e;
  }
  return out;
}

function rsiSeries(values, period = 14) {
  const out = new Array(values.length).fill(null);
  if (values.length <= period) return out;
  let gains = 0, losses = 0;
  for (let i = 1; i <= period; i++) {
    const d = values[i] - values[i - 1];
    if (d >= 0) gains += d; else losses -= d;
  }
  let ag = gains / period, al = losses / period;
  out[period] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  for (let i = period + 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    ag = (ag * (period - 1) + Math.max(d, 0)) / period;
    al = (al * (period - 1) + Math.max(-d, 0)) / period;
    out[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return out;
}

function trueRange(c, prevClose) {
  return Math.max(c.high - c.low, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose));
}

/** Wilder ATR. out[i] = ATR at i; null before `period` completed candles. */
function atrSeries(candles, period = 14) {
  const out = new Array(candles.length).fill(null);
  if (candles.length <= period) return out;
  let atr = 0;
  for (let i = 1; i <= period; i++) atr += trueRange(candles[i], candles[i - 1].close);
  atr /= period;
  out[period] = atr;
  for (let i = period + 1; i < candles.length; i++) {
    const tr = trueRange(candles[i], candles[i - 1].close);
    atr = (atr * (period - 1) + tr) / period;
    out[i] = atr;
  }
  return out;
}

/** Average volume of the `lookback` sessions preceding index i. */
function averageVolume(candles, i, lookback = 20) {
  const from = Math.max(0, i - lookback);
  if (i <= from) return null;
  return avg(candles.slice(from, i).map(c => c.volume || 0));
}

/** Rolling highest high / lowest low ending at i (inclusive). */
function rollingHigh(candles, i, period = 252) {
  if (i < 0) return null;
  const from = Math.max(0, i - period + 1);
  return Math.max(...candles.slice(from, i + 1).map(c => c.high));
}
function rollingLow(candles, i, period = 252) {
  if (i < 0) return null;
  const from = Math.max(0, i - period + 1);
  return Math.min(...candles.slice(from, i + 1).map(c => c.low));
}

/** Simple return over `periods` sessions ending at index i, in percent. */
function returnPct(closes, i, periods) {
  if (i < periods || !closes[i - periods]) return null;
  return (closes[i] / closes[i - periods] - 1) * 100;
}

/** Close Location Value: 1 = closed at the high, 0 = closed at the low. */
function clv(candle) {
  const range = candle.high - candle.low;
  return range > 0 ? (candle.close - candle.low) / range : 0.5;
}

/** Gap of candle i relative to the previous close, in percent. */
function gapPct(candles, i) {
  if (i < 1 || !candles[i].open || !candles[i - 1].close) return null;
  return (candles[i].open - candles[i - 1].close) / candles[i - 1].close * 100;
}

/** Build the full indicator bundle for a symbol's completed daily candles. */
function computeIndicators(candles, cfg) {
  const closes = candles.map(c => c.close);
  const n = candles.length;
  const ema20 = emaSeries(closes, cfg.emaFast);
  const ema50 = emaSeries(closes, cfg.emaMid);
  const ema200 = emaSeries(closes, cfg.emaSlow);
  const rsi = rsiSeries(closes, cfg.rsiPeriod);
  const atr = atrSeries(candles, cfg.atrPeriod);
  const at = i => ({
    close: closes[i],
    ema20: ema20[i], ema50: ema50[i], ema200: ema200[i],
    rsi: rsi[i], atr: atr[i],
  });
  return {
    ema20, ema50, ema200, rsi, atr, closes,
    at,
    latest: at(n - 1),
    high52: rollingHigh(candles, n - 1, 252),
    low52: rollingLow(candles, n - 1, 252),
    ret1m: returnPct(closes, n - 1, 21),
    ret3m: returnPct(closes, n - 1, 63),
    ret6m: returnPct(closes, n - 1, 126),
    avgVol20: averageVolume(candles, n - 1, cfg.volumeLookback),
  };
}

module.exports = {
  avg, last, smaSeries, emaSeries, rsiSeries, atrSeries,
  averageVolume, rollingHigh, rollingLow, returnPct, clv, gapPct,
  computeIndicators,
};
