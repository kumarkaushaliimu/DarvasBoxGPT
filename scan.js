/**
 * DarvasBoxGPT — daily scanner CLI.
 *
 *   node scan.js --index=500 [--limit=50] [--offline=data.json] [--no-build]
 *
 * Steps (Phase 9): fetch OHLCV -> validate -> update boxes -> evaluate open
 * trades and trailing stops -> find breakouts -> compute levels and scores ->
 * update persistent state -> write dashboard data and index.html.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { resolveConfig } = require('./lib/config');
const { loadUniverse, fetchCandles, fetchBenchmark } = require('./lib/data');
const { scanAll } = require('./lib/scanner');
const { loadState, saveState, mergeState } = require('./lib/state');

const args = process.argv.slice(2);
const arg = (name, def = null) => {
  const hit = args.find(a => a.startsWith('--' + name + '='));
  return hit ? hit.slice(name.length + 3) : def;
};

(async () => {
  const cwd = process.cwd();
  const cfg = resolveConfig({
    index: arg('index', '500'),
    maxDataAgeDays: Number(arg('max-data-age', 4)),
  });
  const limit = Number(arg('limit', 0)) || 0;
  const offline = arg('offline', null);
  const noBuild = args.includes('--no-build');

  const statePath = arg('state', cfg.stateFile);
  const outPath = arg('out', cfg.outputFile);
  const state = loadState(statePath, cwd);

  const universe = await loadUniverse(cfg, cwd);
  const list = limit ? universe.slice(0, limit) : universe;
  console.log(`[1/6] Universe: NIFTY ${cfg.index} — ${list.length} symbols`);

  const benchmark = offline ? { ret1m: null, ret3m: null, ret6m: null, issue: 'offline mode' }
    : await fetchBenchmark(cfg);
  console.log('[2/6] Benchmark 3M return:', benchmark.ret3m == null ? 'n/a' : benchmark.ret3m.toFixed(2) + '%');

  let rows;
  if (offline) {
    // Offline file: { "SYMBOL": [ {date,open,high,low,close,volume}, ... ], ... }
    const raw = JSON.parse(fs.readFileSync(path.resolve(cwd, offline), 'utf8'));
    rows = list.filter(c => raw[c.symbol]).map(c => ({ meta: c, candles: raw[c.symbol], issues: [] }));
  } else {
    rows = [];
    for (const meta of list) {
      const got = await fetchCandles(meta.symbol, cfg);
      if (got.candles.length) rows.push({ meta, ...got });
      await new Promise(r => setTimeout(r, 40));
    }
  }
  console.log(`[3/6] Fetched ${rows.length} symbols with usable completed candles`);

  const result = scanAll(rows, benchmark, cfg, state);
  console.log(`[4/6] Scanned: ${result.summary.buySignals} breakouts, ` +
    `${result.summary.confirmedBoxes} confirmed boxes, ${result.summary.activeTrades} active trades, ` +
    `${result.summary.recommended} recommended`);

  const freshSymbols = {};
  for (const s of result.stocks) {
    const hist = state.symbols?.[s.symbol] || {};
    freshSymbols[s.symbol] = {
      boxes: extractBoxes(s, hist),
      signals: s.signals,
      trades: s.trades,
      openPosition: s.activePosition,
      trailingSL: s.trailingSL,
      lastSeen: s.asOf,
    };
  }
  const nextState = mergeState(state, { symbols: freshSymbols }, {
    lastScanDate: result.lastScanDate,
    scannedAt: result.generatedAt,
    dataStatus: result.dataStatus,
  });
  saveState(statePath, nextState, cwd);
  console.log(`[5/6] State saved to ${statePath}`);

  fs.writeFileSync(path.resolve(cwd, outPath), JSON.stringify(result));
  console.log(`[6/6] Wrote ${outPath}`);

  if (!noBuild) {
    const { build } = require('./build');
    build(cfg, cwd);
  }
})().catch(e => { console.error('FATAL', e); process.exit(1); });

/** Persist the box referenced by the dashboard plus any historical boxes. */
function extractBoxes(stock, hist) {
  const boxes = [...(hist.boxes || [])];
  if (stock.box && !boxes.some(b => b.id === stock.box.id)) boxes.push(stock.box);
  return boxes;
}
