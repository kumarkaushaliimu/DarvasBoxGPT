/**
 * Phase 8 glue — enrich each symbol's engine output for the dashboard.
 */
'use strict';

const { resolveConfig } = require('./config');
const { computeIndicators } = require('./indicators');
const { detectBoxes, riskClass, rrClass } = require('./box-detector');
const { scoreBuy } = require('./scoring');
const { historyFor } = require('./state');

function scanStock(candles, meta, benchmark, cfg, state = null) {
  const config = resolveConfig(cfg);
  const symbol = meta.symbol;
  const n = candles.length;
  const ind = computeIndicators(candles, config);
  const det = detectBoxes(candles, {
    ...config,
    config,
    symbol,
    benchmark: benchmark && !benchmark.issue ? benchmark : null,
  });

  const price = ind.latest.close;
  const high52 = ind.high52;
  const nearHigh = high52 ? (price / high52 - 1) * 100 : null;
  const ret = { m1: ind.ret1m, m3: ind.ret3m, m6: ind.ret6m };
  const rs = benchmark ? {
    m1: ret.m1 != null && benchmark.ret1m != null ? ret.m1 - benchmark.ret1m : null,
    m3: ret.m3 != null && benchmark.ret3m != null ? ret.m3 - benchmark.ret3m : null,
    m6: ret.m6 != null && benchmark.ret6m != null ? ret.m6 - benchmark.ret6m : null,
  } : { m1: null, m3: null, m6: null };

  const ema50SlopePct = ind.ema50[n - 1] != null && ind.ema50[n - 1 - config.slopeLookback] != null
    ? (ind.ema50[n - 1] / ind.ema50[n - 1 - config.slopeLookback] - 1) * 100 : null;
  const trend = {
    above200: ind.ema200[n - 1] != null && price > ind.ema200[n - 1],
    ema50Above200: ind.ema50[n - 1] != null && ind.ema200[n - 1] != null &&
      ind.ema50[n - 1] > ind.ema200[n - 1],
    ema50SlopePct,
    ema50SlopeUp: ema50SlopePct != null && ema50SlopePct > 0,
    ema20Above50: ind.ema20[n - 1] != null && ind.ema50[n - 1] != null &&
      ind.ema20[n - 1] > ind.ema50[n - 1],
  };

  const buyIdx = det.signals.findLastIndex(s => s.type === 'BUY');
  const lastBuy = buyIdx >= 0 ? det.signals[buyIdx] : null;
  const signalsAfter = buyIdx >= 0 ? det.signals.slice(buyIdx + 1) : [];
  const lastExit = signalsAfter.find(s => s.type === 'EXIT') || null;
  const active = !!lastBuy && !lastExit && !!det.position;

  // Recover the signal's bar position from its date (no look-ahead involved).
  const barIndexOf = date => candles.findIndex(c => c.date === date);
  const buyBar = lastBuy ? barIndexOf(lastBuy.date) : -1;
  const signalAgeDays = buyBar >= 0 ? n - 1 - buyBar : null;

  const chosenBox = det.activeBox || det.lastBox || null;
  const persisted = state ? historyFor(state, symbol) : { boxes: [], signals: [], trades: [] };
  const allTrades = [...persisted.trades, ...det.trades]
    .filter((t, i, arr) => arr.findIndex(x => x.id === t.id) === i)
    .sort((a, b) => String(a.exitDate).localeCompare(String(b.exitDate)));
  const lastTrade = allTrades.length ? allTrades[allTrades.length - 1] : null;
  const failedBreakout = !!lastTrade && /failed breakout/i.test(lastTrade.exitReason || '') ||
    signalsAfter.some(s => s.type === 'EXIT' && /failed breakout/i.test(s.reason || ''));

  const allSignals = [...persisted.signals, ...det.signals]
    .filter((s, i, arr) => arr.findIndex(x => x.id === s.id) === i)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));

  const enriched = {
    symbol,
    name: (meta.name || symbol).replace(/\s+Ltd\.?$/i, '').trim(),
    sector: meta.sector || '',
    price,
    asOf: candles[n - 1].date,
    indicators: {
      ema20: ind.ema20[n - 1], ema50: ind.ema50[n - 1], ema200: ind.ema200[n - 1],
      rsi: ind.rsi[n - 1], atr14: ind.atr[n - 1], high52, low52: ind.low52, nearHigh,
    },
    returns: ret,
    rs,
    trend,
    box: chosenBox ? {
      id: chosenBox.id, top: chosenBox.top, bottom: chosenBox.bottom,
      heightPct: chosenBox.heightPct, duration: chosenBox.duration,
      atrRatio: chosenBox.atrRatio, volContracting: chosenBox.volContracting,
      status: chosenBox.status, topDate: chosenBox.topDate,
      bottomDate: chosenBox.bottomDate, topConfirmDate: chosenBox.topConfirmDate,
      bottomConfirmDate: chosenBox.bottomConfirmDate,
    } : null,
    breakout: lastBuy ? {
      date: lastBuy.date, price: lastBuy.price,
      marginPct: lastBuy.marginPct, volumeRatio: lastBuy.volumeRatio,
      clv: lastBuy.clv, gapPct: lastBuy.gapPct, gapReview: lastBuy.gapReview,
    } : null,
    entry: lastBuy ? {
      reference: lastBuy.price,
      nextOpen: buyBar >= 0 && candles[buyBar + 1] ? candles[buyBar + 1].open : null,
      initialSL: lastBuy.initialSL,
      structuralInvalidation: lastBuy.structuralInvalidation,
      riskPct: lastBuy.riskPct, riskClass: lastBuy.riskClass,
    } : null,
    reward: lastBuy ? {
      target: lastBuy.target, projectedRR: lastBuy.projectedRR, rrClass: lastBuy.rrClass,
    } : null,
    trailingSL: active ? det.trailingSL : null,
    activePosition: active,
    failedBreakout,
    breakoutConfirmed: !!lastBuy,
    signalAgeDays,
    clv: lastBuy?.clv ?? null,
    volumeRatio: lastBuy?.volumeRatio ?? null,
    projectedRR: lastBuy?.projectedRR ?? null,
    riskPct: lastBuy?.riskPct ?? null,
    gapReview: lastBuy?.gapReview ?? false,
    buy: null,
    signals: allSignals.slice(-40),
    trades: allTrades.slice(-20),
    candles,
  };

  // Only rank a recent BUY. Stale signals lose freshness points naturally.
  if (lastBuy && signalAgeDays != null && signalAgeDays <= 30) {
    enriched.buy = scoreBuy(enriched, config);
  }
  return enriched;
}

function scanAll(rows, benchmark, cfg, state = null) {
  const config = resolveConfig(cfg);
  const stocks = [];
  const dataIssues = [];
  const lastScans = [];
  for (const row of rows) {
    try {
      const scanned = scanStock(row.candles, row.meta, benchmark, config, state);
      stocks.push(scanned);
      lastScans.push(scanned.asOf);
      if (row.issues && row.issues.length) {
        dataIssues.push({ symbol: row.meta.symbol, reason: row.issues.join('; ') });
      }
    } catch (e) {
      dataIssues.push({ symbol: row.meta.symbol, reason: 'scan error: ' + e.message });
    }
  }
  const lastScanDate = lastScans.sort().at(-1) || null;
  const dataStatus = lastScanDate && isStale(lastScanDate, config.maxDataAgeDays) ? 'DATA_STALE' : 'OK';
  const summary = {
    stocksScanned: stocks.length,
    buySignals: stocks.filter(s => s.breakout).length,
    confirmedBoxes: stocks.filter(s => s.box && s.box.status === 'CONFIRMED').length,
    activeTrades: stocks.filter(s => s.activePosition).length,
    recommended: stocks.filter(s => s.buy && s.buy.recommended).length,
    dataStale: dataStatus === 'DATA_STALE',
  };
  return {
    title: 'Darvas Box Scanner — NIFTY ' + config.index,
    index: config.index,
    generatedAt: new Date().toISOString(),
    lastScanDate,
    dataStatus,
    benchmark: benchmark ? { ret1m: benchmark.ret1m, ret3m: benchmark.ret3m, ret6m: benchmark.ret6m } : null,
    summary,
    dataIssues,
    stocks,
  };
}

function isStale(dateStr, maxAgeDays = 4) {
  const age = (Date.now() - new Date(dateStr + 'T00:00:00Z').getTime()) / 86400000;
  return age > maxAgeDays;
}

module.exports = { scanStock, scanAll, isStale };
