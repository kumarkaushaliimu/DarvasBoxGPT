/**
 * Phase 9 — persistent state.
 *
 * Box history, signals and tracked trades survive a scanner restart. Records
 * are keyed by deterministic ids, so re-running the same daily scan never
 * creates duplicates.
 */
'use strict';

const fs = require('fs');
const path = require('path');

function initialState() {
  return {
    version: 2,
    lastScanDate: null,
    lastSuccessfulScanAt: null,
    dataStatus: 'OK',
    symbols: {},
  };
}

const OBSOLETE_EXIT = /failed breakout|close below ema50/i;

/** Drop records produced by exit rules that are no longer part of the strategy. */
function migrate(symbols) {
  for (const rec of Object.values(symbols || {})) {
    rec.trades = (rec.trades || []).filter(t => !OBSOLETE_EXIT.test(String(t.exitReason || '')));
    rec.signals = (rec.signals || []).filter(s =>
      s.type !== 'EXIT' || !OBSOLETE_EXIT.test(String(s.reason || s.explanation || '')));
  }
  return symbols;
}

function loadState(file = 'state.json', cwd = process.cwd()) {
  const p = path.resolve(cwd, file);
  if (!fs.existsSync(p)) return initialState();
  try {
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    return { ...initialState(), ...parsed, symbols: migrate(parsed.symbols || {}) };
  } catch (e) {
    console.warn('State file unreadable, starting fresh:', e.message);
    return initialState();
  }
}

function saveState(file, state, cwd = process.cwd()) {
  const p = path.resolve(cwd, file);
  fs.writeFileSync(p, JSON.stringify(state));
  return p;
}

/** Upsert by id, keeping the first-seen copy of an immutable record. */
function upsertById(list, incoming) {
  const seen = new Map(list.map(x => [x.id, x]));
  for (const item of incoming) if (!seen.has(item.id)) seen.set(item.id, item);
  return [...seen.values()];
}

/**
 * Merge a fresh scan result into prior persistent state.
 * `fresh.symbols` maps symbol -> { boxes, signals, trades, position }.
 */
function mergeState(prev, fresh, meta = {}) {
  const out = { ...prev, symbols: { ...(prev.symbols || {}) } };
  const symbols = fresh.symbols || {};
  for (const [symbol, rec] of Object.entries(symbols)) {
    const old = out.symbols[symbol] || { boxes: [], signals: [], trades: [] };
    out.symbols[symbol] = {
      boxes: upsertById(old.boxes || [], rec.boxes || []),
      signals: upsertById(old.signals || [], rec.signals || []),
      trades: upsertById(old.trades || [], rec.trades || []),
      openPosition: rec.openPosition ?? old.openPosition ?? null,
      trailingSL: rec.trailingSL ?? old.trailingSL ?? null,
      lastSeen: rec.lastSeen ?? old.lastSeen ?? null,
      dataIssue: rec.dataIssue ?? null,
    };
  }
  if (meta.lastScanDate) out.lastScanDate = meta.lastScanDate;
  if (meta.scannedAt) out.lastSuccessfulScanAt = meta.scannedAt;
  if (meta.dataStatus) out.dataStatus = meta.dataStatus;
  return out;
}

/** Read historical boxes/trades/signals for a symbol from persisted state. */
function historyFor(state, symbol) {
  const rec = (state.symbols || {})[symbol] || {};
  return {
    boxes: rec.boxes || [],
    signals: rec.signals || [],
    trades: rec.trades || [],
  };
}

module.exports = { initialState, loadState, saveState, mergeState, historyFor, upsertById };
