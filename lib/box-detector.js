/**
 * DarvasBoxGPT — core scanning engine (Phases 2–6).
 *
 * Single chronological pass over completed daily candles. No look-ahead:
 * every decision at candle i uses only candles 0..i. The function is pure —
 * repeat scans over the same candles produce identical ids and signals, which
 * makes daily refreshes idempotent.
 *
 * Emits: boxes (full lifecycle), signals (BUY / RAISE_SL / EXIT /
 * MISSED_BREAKOUT / INVALIDATED / GAP_REVIEW), and the open position.
 */
'use strict';

const {
  emaSeries, rsiSeries, atrSeries, averageVolume,
  clv, gapPct, returnPct,
} = require('./indicators');
const { resolveConfig } = require('./config');

const riskClass = (r, cfg) =>
  r == null ? 'unknown'
    : r < cfg.riskBands.low ? 'Low'
      : r < cfg.riskBands.moderate ? 'Moderate'
        : r < cfg.riskBands.high ? 'High' : 'Avoid / review';

const rrClass = (rr, cfg) =>
  rr == null ? 'unknown'
    : rr < cfg.rrBands.unattractive ? 'Unattractive'
      : rr < cfg.rrBands.weak ? 'Weak'
        : rr < cfg.rrBands.acceptable ? 'Acceptable' : 'Attractive';

function detectBoxes(candles, opts = {}) {
  const cfg = resolveConfig(opts.config || opts);
  const symbol = opts.symbol || 'UNKNOWN';
  const benchmark = opts.benchmark || null;
  const n = candles.length;

  const closes = candles.map(c => c.close);
  const ema20 = emaSeries(closes, cfg.emaFast);
  const ema50 = emaSeries(closes, cfg.emaMid);
  const ema200 = emaSeries(closes, cfg.emaSlow);
  const rsi = rsiSeries(closes, cfg.rsiPeriod);
  const atr = atrSeries(candles, cfg.atrPeriod);

  const boxes = [];
  const signals = [];
  const trades = [];
  const metrics = {
    config: {
      confirmBars: cfg.confirmBars, maxBoxHeightPct: cfg.maxBoxHeightPct,
      minBoxDuration: cfg.minBoxDuration, minBreakoutMarginPct: cfg.minBreakoutMarginPct,
      volumeRatio: cfg.volumeRatio, atrStopMult: cfg.atrStopMult,
      minRecommendedRR: cfg.minRecommendedRR, maxRecommendedRiskPct: cfg.maxRecommendedRiskPct,
    },
    rejected: {},
  };
  const reject = reason => { metrics.rejected[reason] = (metrics.rejected[reason] || 0) + 1; };

  let seq = 0;
  let candidate = null;      // FORMING box (not yet confirmed)
  let latestBox = null;      // latest CONFIRMED box awaiting breakout
  let pendingTop = null;
  let pendingBottom = null;
  let position = null;
  let trailingSL = null;
  let lastFailedBoxSeq = null;

  const signal = (type, date, extra) => {
    signals.push({
      id: `${symbol}:${date}:${type}:${extra?.boxId ?? '-'}`,
      type, symbol, date, ...extra,
    });
  };

  const mkBox = (top, topIdx, topConfirmIdx) => ({
    id: `${symbol}:B${++seq}`, seq, symbol,
    top,
    topDate: candles[topIdx].date,
    topIdx,
    topConfirmDate: candles[topConfirmIdx].date,
    topConfirmIdx,
    topAtr: atr[topIdx] ?? null,
    bottom: null, bottomDate: null, bottomIdx: null,
    bottomConfirmDate: null, bottomConfirmIdx: null, bottomAtr: null,
    height: null, heightPct: null, duration: null, formingDuration: null,
    atrRatio: null, volContracting: null, violations: 0, stable: true,
    status: 'FORMING',
  });

  for (let i = 0; i < n; i++) {
    const c = candles[i];
    const prevClose = i > 0 ? candles[i - 1].close : null;
    const A = atr[i] ?? null;

    // Relative strength at this candle (benchmark returns supplied by scanner).
    const rs = benchmark ? {
      m1: returnPct(closes, i, 21) != null && benchmark.ret1m != null
        ? returnPct(closes, i, 21) - benchmark.ret1m : null,
      m3: returnPct(closes, i, 63) != null && benchmark.ret3m != null
        ? returnPct(closes, i, 63) - benchmark.ret3m : null,
      m6: returnPct(closes, i, 126) != null && benchmark.ret6m != null
        ? returnPct(closes, i, 126) - benchmark.ret6m : null,
    } : null;

    // ---- 1. Track the open trade: MFE/MAE, trailing stop, exits ------------
    if (position) {
      position.mfe = Math.max(position.mfe, c.high - position.entry);
      position.mae = Math.min(position.mae, c.low - position.entry);
      position.barsHeld = i - position.entryIdx;
      position.lastClose = c.close;
    }

    if (position && candidate == null) {
      // New CONFIRMED box can raise the stop. Only a higher box, only if the
      // existing stop was not breached, and never lower the stop.
      if (latestBox && latestBox.seq > position.boxSeq && latestBox.bottom != null &&
          position.lastRaiseBoxSeq !== latestBox.seq && A != null) {
        const notBreached = trailingSL == null || c.low > trailingSL;
        let newSL = latestBox.bottom - cfg.atrStopMult * A;
        if (newSL > trailingSL && notBreached) {
          const oldSL = trailingSL;
          trailingSL = newSL;
          position.lastRaiseBoxSeq = latestBox.seq;
          position.raises.push({
            date: c.date, oldSL, newSL, boxId: latestBox.id,
            reason: 'New confirmed box bottom - 0.2 × ATR(14)',
          });
          latestBox.status = 'TRADED';
          signal('RAISE_SL', c.date, {
            boxId: latestBox.id, oldSL, newSL,
            protectedProfit: newSL - position.entry,
            reason: 'New confirmed box bottom - 0.2 × ATR(14)',
          });
        }
      }
    }

    if (position && trailingSL != null && c.low <= trailingSL) {
      // Priority 1: stop breached. A gap-down is exited at the open, not at the
      // old stop, so the recorded exit price is realistic.
      const gapDown = c.open != null && c.open < trailingSL;
      const exitPrice = gapDown ? c.open : trailingSL;
      const reason = gapDown
        ? 'Stop breached at open (gap down)'
        : 'Stop triggered (intraday low touched trailing SL)';
      const trade = finalize(position, exitPrice, c.date, reason, {
        estimated: gapDown, gapDown, boxTop: position.boxTop,
      });
      trades.push(trade);
      signal('EXIT', c.date, {
        boxId: position.boxId, price: exitPrice, entry: position.entry,
        pnlPerShare: exitPrice - position.entry, reason,
        estimated: gapDown, gapDown, explanation: trade.explanation,
      });
      if (position.boxSeq != null) {
        const b = boxes.find(x => x.seq === position.boxSeq);
        if (b) b.status = b.status === 'TRADED' ? 'TRADED' : 'BROKEN_DOWN';
      }
      position = null; trailingSL = null; latestBox = null;
      reject('stop_hit');
      continue;
    }

    if (position && cfg.enableFailedBreakoutExit && c.close < position.boxTop) {
      // Priority 2: the breakout premise is invalid — close back below the
      // original breakout box top, even though the lower stop was not touched.
      const trade = finalize(position, c.close, c.date, 'Failed breakout (close below box top)', {
        boxTop: position.boxTop,
      });
      trades.push(trade);
      signal('EXIT', c.date, {
        boxId: position.boxId, price: c.close, entry: position.entry,
        pnlPerShare: c.close - position.entry,
        reason: 'Failed breakout (close below box top)',
        boxTop: position.boxTop, explanation: trade.explanation,
      });
      const b = boxes.find(x => x.seq === position.boxSeq);
      if (b) b.status = 'BROKEN_DOWN';
      lastFailedBoxSeq = position.boxSeq;
      position = null; trailingSL = null; latestBox = null;
      reject('failed_breakout');
      continue;
    }

    if (position && cfg.enableEma50Exit && ema50[i] != null &&
        c.close < ema50[i] && ema50[i] > (trailingSL ?? -Infinity)) {
      // Priority 3 (optional): close below EMA50, above the current stop.
      const trade = finalize(position, c.close, c.date, 'Close below EMA50', {});
      trades.push(trade);
      signal('EXIT', c.date, {
        boxId: position.boxId, price: c.close, entry: position.entry,
        pnlPerShare: c.close - position.entry,
        reason: 'Close below EMA50', explanation: trade.explanation,
      });
      position = null; trailingSL = null; latestBox = null;
      reject('ema50_exit');
      continue;
    }

    // ---- 2. Breakout evaluation on the latest CONFIRMED box ----------------
    if (!position && latestBox && latestBox.status === 'CONFIRMED' &&
        latestBox.bottom != null && candidate == null) {
      const box = latestBox;
      const freshBoxOk = !cfg.requireFreshBoxAfterFailure ||
        lastFailedBoxSeq == null || box.seq > lastFailedBoxSeq;

      if (c.close > box.top) {
        box.status = 'BROKEN_UP';
        box.breakoutDate = c.date;
        box.breakoutClose = c.close;
        const marginPct = (c.close - box.top) / box.top * 100;
        const avgVol = averageVolume(candles, i, cfg.volumeLookback);
        const volRatio = avgVol > 0 ? c.volume / avgVol : null;
        const clvVal = clv(c);
        const gap = gapPct(candles, i);
        const gapReview = gap != null && gap > cfg.gapReviewPct;
        const ema50Slope = ema50[i] != null && ema50[i - cfg.slopeLookback] != null
          ? (ema50[i] / ema50[i - cfg.slopeLookback] - 1) * 100 : null;
        const trendOk = ema200[i] != null && c.close > ema200[i] &&
          ema50[i] != null && ema200[i] != null && ema50[i] > ema200[i] &&
          ema50Slope != null && ema50Slope > 0;
        const rsOk = cfg.requirePositiveRs
          ? (rs && rs.m3 != null && rs.m3 > 0) : true;

        const checks = {
          confirmed: box.status === 'BROKEN_UP',
          closeAboveTop: c.close > box.top,
          margin: marginPct >= cfg.minBreakoutMarginPct,
          volume: volRatio != null && volRatio >= cfg.volumeRatio,
          trend: trendOk,
          relativeStrength: rsOk,
          clv: clvVal >= cfg.minClv,
          gap: !gapReview || !cfg.gapBlocksBuy,
          freshBox: freshBoxOk,
        };
        const passed = Object.values(checks).every(Boolean);

        if (passed) {
          const initialSL = box.bottom - cfg.atrStopMult * (A ?? 0);
          const riskPct = (c.close - initialSL) / c.close * 100;
          const target = box.top + box.height;
          const projectedRR = (c.close - initialSL) > 0
            ? (target - c.close) / (c.close - initialSL) : null;
          box.status = 'TRADED';
          position = {
            id: `${symbol}:T:${c.date}:${box.id}`,
            symbol, boxId: box.id, boxSeq: box.seq, boxTop: box.top,
            entry: c.close, entryDate: c.date, entryIdx: i,
            initialSL, structuralInvalidation: box.bottom,
            target, riskPct, projectedRR,
            atr: A, marginPct, volumeRatio: volRatio, clv: clvVal,
            gapPct: gap, gapReview,
            raises: [], lastRaiseBoxSeq: null,
            mfe: 0, mae: 0, barsHeld: 0, lastClose: c.close,
          };
          trailingSL = initialSL;
          latestBox = null;
          signal('BUY', c.date, {
            boxId: box.id, price: c.close,
            boxTop: box.top, boxBottom: box.bottom,
            marginPct, volumeRatio: volRatio, clv: clvVal, gapPct: gap, gapReview,
            initialSL, structuralInvalidation: box.bottom,
            riskPct, riskClass: riskClass(riskPct, cfg),
            target, projectedRR, rrClass: rrClass(projectedRR, cfg),
            atr: A, rs, ema20: ema20[i], ema50: ema50[i], ema200: ema200[i],
            rsi: rsi[i], ema50Slope, checks,
            explanation: `Close ${c.close.toFixed(2)} above confirmed box top ${box.top.toFixed(2)} ` +
              `(+${marginPct.toFixed(2)}%) on ${volRatio.toFixed(2)}× volume, CLV ${clvVal.toFixed(2)}; ` +
              `trend and relative-strength filters passed. Initial SL ${initialSL.toFixed(2)} ` +
              `= box bottom ${box.bottom.toFixed(2)} − ${cfg.atrStopMult}×ATR(${(A ?? 0).toFixed(2)}).`,
          });
        } else {
          reject('breakout_checks_failed');
          const failed = Object.entries(checks).filter(([, v]) => !v).map(([k]) => k);
          box.breakoutFailedChecks = failed;
          signal('BREAKOUT_REJECTED', c.date, {
            boxId: box.id, price: c.close, failedChecks: failed,
            explanation: `Close above box top but failed: ${failed.join(', ')}.`,
          });
        }
      }

      // Close below box bottom invalidates a confirmed box (before any trade).
      if (latestBox && c.close < latestBox.bottom && latestBox.status === 'CONFIRMED') {
        latestBox.status = 'INVALIDATED';
        signal('INVALIDATED', c.date, {
          boxId: latestBox.id, price: c.close,
          reason: 'Close below box bottom',
          explanation: 'Daily close below the confirmed box bottom; box is no longer valid.',
        });
        latestBox = null;
        reject('box_invalidated');
      }
    }

    // ---- 3. Box formation: top then bottom confirmation --------------------
    const refTop = Math.max(
      pendingTop?.value ?? -Infinity,
      candidate?.top ?? -Infinity,
      latestBox?.top ?? -Infinity,
      position?.boxTop ?? -Infinity,
    );

    if (c.high > refTop) {
      // A close above a not-yet-confirmed top is a missed breakout, never a BUY.
      if (candidate && candidate.status === 'FORMING' && candidate.bottom == null &&
          c.close > candidate.top) {
        signal('MISSED_BREAKOUT', c.date, {
          boxId: candidate.id, price: c.close, boxTop: candidate.top,
          reason: 'Close above candidate top before bottom confirmation',
          explanation: 'Price closed above the candidate box top before the bottom was confirmed; no BUY is generated.',
        });
        reject('missed_breakout');
      }
      // A new high resets any unconfirmed candidate and any pending bottom.
      if (candidate && candidate.status === 'FORMING') {
        candidate.status = 'INVALIDATED';
        candidate.invalidatedDate = c.date;
        boxes.push(candidate);
      }
      candidate = null;
      pendingTop = { value: c.high, idx: i };
      pendingBottom = null;
    }

    // Breakout before bottom confirmation => missed, never a BUY.
    if (candidate && candidate.status === 'FORMING' && candidate.bottom == null &&
        c.close > candidate.top) {
      signal('MISSED_BREAKOUT', c.date, {
        boxId: candidate.id, price: c.close, boxTop: candidate.top,
        reason: 'Close above candidate top before bottom confirmation',
        explanation: 'Price closed above the candidate box top before the bottom was confirmed; no BUY is generated.',
      });
      candidate.status = 'INVALIDATED';
      candidate.invalidatedDate = c.date;
      boxes.push(candidate);
      candidate = null;
      pendingBottom = null;
      pendingTop = { value: c.high, idx: i };
      reject('missed_breakout');
    }

    // Confirm pending top after `confirmBars` completed sessions with no higher high.
    if (pendingTop && i >= pendingTop.idx + cfg.confirmBars) {
      let violated = false;
      for (let j = pendingTop.idx + 1; j <= i; j++) {
        if (candles[j].high > pendingTop.value) { violated = true; break; }
      }
      if (!violated) {
        candidate = mkBox(pendingTop.value, pendingTop.idx, i);
        pendingTop = null;
      } else {
        pendingTop = { value: candlestickHigh(candles, pendingTop.idx, i), idx: argHigh(candles, pendingTop.idx, i) };
      }
    }

    // Confirm pending bottom after `confirmBars` sessions with no lower low.
    if (candidate && candidate.bottom == null) {
      let candLow = Infinity, candIdx = -1;
      for (let j = candidate.topIdx; j <= i; j++) {
        if (candles[j].low < candLow) { candLow = candles[j].low; candIdx = j; }
      }
      if (candLow < Infinity) {
        if (!pendingBottom || candLow < pendingBottom.value) {
          pendingBottom = { value: candLow, idx: candIdx };
        }
        if (i >= pendingBottom.idx + cfg.confirmBars) {
          let violated = false;
          for (let j = pendingBottom.idx + 1; j <= i; j++) {
            if (candles[j].low < pendingBottom.value) { violated = true; break; }
          }
          if (!violated) {
            const height = candidate.top - pendingBottom.value;
            const heightPct = height / candidate.top * 100;
            const duration = pendingBottom.idx - candidate.topIdx;
            const atrTop = candidate.topAtr;
            const atrBottom = atr[i] ?? null;
            const atrRatio = (atrTop && atrBottom && atrTop > 0) ? atrBottom / atrTop : null;
            const volContracting = atrRatio != null ? atrRatio < 1 : null;
            const qualityOk =
              heightPct <= cfg.maxBoxHeightPct &&
              duration >= cfg.minBoxDuration &&
              (!cfg.requireAtrContraction || volContracting === true);

            if (qualityOk) {
              candidate.bottom = pendingBottom.value;
              candidate.bottomDate = candles[pendingBottom.idx].date;
              candidate.bottomIdx = pendingBottom.idx;
              candidate.bottomConfirmDate = c.date;
              candidate.bottomConfirmIdx = i;
              candidate.bottomAtr = atrBottom;
              candidate.height = height;
              candidate.heightPct = heightPct;
              candidate.duration = duration;
              candidate.formingDuration = i - candidate.topConfirmIdx;
              candidate.atrRatio = atrRatio;
              candidate.volContracting = volContracting;
              candidate.stable = candidate.violations === 0;
              candidate.status = 'CONFIRMED';
              boxes.push(candidate);
              latestBox = candidate;
              candidate = null;
            } else {
              reject(qualityFailReason(heightPct, duration, cfg, volContracting));
              candidate.status = 'INVALIDATED';
              candidate.invalidatedDate = c.date;
              boxes.push(candidate);
              candidate = null;
              latestBox = null;
            }
            pendingBottom = null;
          } else {
            pendingBottom = null;
          }
        }
      }
    }
  }

  return {
    symbol,
    boxes,
    signals,
    trades,
    position,
    trailingSL,
    activeBox: latestBox && latestBox.status === 'CONFIRMED' ? latestBox : null,
    lastBox: boxes.length ? boxes[boxes.length - 1] : null,
    metrics,
  };
}

function candlestickHigh(candles, from, to) {
  let v = -Infinity;
  for (let j = from; j <= to; j++) v = Math.max(v, candles[j].high);
  return v;
}
function argHigh(candles, from, to) {
  let v = -Infinity, idx = from;
  for (let j = from; j <= to; j++) if (candles[j].high > v) { v = candles[j].high; idx = j; }
  return idx;
}
function qualityFailReason(heightPct, duration, cfg, volContracting) {
  if (heightPct > cfg.maxBoxHeightPct) return 'box_too_wide';
  if (duration < cfg.minBoxDuration) return 'box_too_short';
  if (cfg.requireAtrContraction && volContracting !== true) return 'no_atr_contraction';
  return 'box_quality';
}

function finalize(pos, exitPrice, exitDate, reason, extra = {}) {
  const pnl = exitPrice - pos.entry;
  const rMultiple = (pos.entry - pos.initialSL) > 0 ? pnl / (pos.entry - pos.initialSL) : null;
  return {
    id: pos.id,
    symbol: pos.symbol || undefined,
    boxId: pos.boxId,
    entry: pos.entry, entryDate: pos.entryDate,
    initialSL: pos.initialSL, structuralInvalidation: pos.structuralInvalidation,
    target: pos.target, riskPct: pos.riskPct, projectedRR: pos.projectedRR,
    raises: pos.raises.map(r => ({ ...r })),
    finalSL: pos.raises.length ? pos.raises[pos.raises.length - 1].newSL : pos.initialSL,
    exit: exitPrice, exitDate, exitReason: reason,
    pnlPerShare: pnl,
    pnlPct: (pnl / pos.entry) * 100,
    rMultiple,
    mfe: pos.mfe, mae: pos.mae, barsHeld: pos.barsHeld,
    status: 'EXIT',
    estimatedExit: !!extra.estimated,
    gapDown: !!extra.gapDown,
    explanation: `Exited at ${exitPrice.toFixed(2)} on ${exitDate}: ${reason}. ` +
      `Entry ${pos.entry.toFixed(2)}, final stop ${extra.estimated ? 'n/a (gap)' : (pos.raises.length ? pos.raises[pos.raises.length - 1].newSL : pos.initialSL).toFixed(2)}.`,
  };
}

module.exports = { detectBoxes, riskClass, rrClass };
