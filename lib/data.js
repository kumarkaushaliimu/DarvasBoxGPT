/**
 * Phase 1 — universe definition and OHLCV data collection.
 *
 * Yahoo Finance is used as the data source (same as the existing project).
 * Only COMPLETED daily candles are passed to the engine; incomplete sessions,
 * malformed rows and illiquid names are excluded with an explicit issue flag.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const YH = { 'User-Agent': UA, Accept: 'application/json,text/plain,*/*' };
const sleep = ms => new Promise(r => setTimeout(r, ms));

function parseConstituents(text) {
  return text.trim().split(/\r?\n/).slice(1).map(line => {
    const m = line.match(/^(.*),([^,]*),([^,]*),([^,]*),([^,]*)$/);
    return m ? { name: m[1].trim(), sector: m[2].trim(), symbol: m[3].trim() } : null;
  }).filter(Boolean);
}

async function loadUniverse(cfg, cwd = process.cwd()) {
  const index = String(cfg.index || '500');
  const local = path.resolve(cwd, 'ind_nifty500list.csv');
  const text = fs.existsSync(local)
    ? fs.readFileSync(local, 'utf8')
    : await (await fetch('https://archives.nseindia.com/content/indices/ind_nifty500list.csv', { headers: { 'User-Agent': UA } })).text();
  const all = parseConstituents(text);
  if (index === '200' || index === '250') {
    const t200 = await (await fetch('https://archives.nseindia.com/content/indices/ind_nifty200list.csv', { headers: { 'User-Agent': UA } })).text();
    return parseConstituents(t200);
  }
  return all;
}

let session = null;
async function yahooSession() {
  const r = await fetch('https://fc.yahoo.com', { headers: YH });
  const cookie = (r.headers.getSetCookie?.() || []).map(c => c.split(';')[0]).join('; ');
  const cr = (await (await fetch('https://query1.finance.yahoo.com/v1/test/getcrumb', {
    headers: { ...YH, Cookie: cookie },
  })).text()).trim();
  session = { cookie, crumb: cr };
  return session;
}

async function getJson(url, tries = 3) {
  if (!session) await yahooSession();
  for (let t = 1; t <= tries; t++) {
    try {
      const r = await fetch(url, { headers: { ...YH, Cookie: session.cookie } });
      if (r.status === 200) return await r.json();
      if (r.status === 404) return null;
      if (r.status === 401) { await yahooSession(); continue; }
      if (r.status === 429 || r.status >= 500) { await sleep(600 * t); continue; }
      return null;
    } catch { await sleep(400 * t); }
  }
  return null;
}

function toCandles(res) {
  const ts = res?.timestamp || [];
  const q = res?.indicators?.quote?.[0] || {};
  const out = [];
  for (let i = 0; i < ts.length; i++) {
    if (q.close?.[i] == null || q.high?.[i] == null || q.low?.[i] == null) continue;
    out.push({
      date: new Date(ts[i] * 1000).toISOString().slice(0, 10),
      open: q.open?.[i] ?? q.close[i],
      high: q.high[i], low: q.low[i], close: q.close[i],
      volume: q.volume?.[i] || 0,
    });
  }
  return out;
}

/**
 * A session is complete when its date is strictly before today (IST) or it is
 * today but the 15:30 IST close has passed. Weekend-dated rows are rejected.
 */
function isCompletedSession(dateStr, now = new Date()) {
  const d = new Date(dateStr + 'T00:00:00Z');
  const day = d.getUTCDay();
  if (day === 0 || day === 6) return false;
  const istNow = new Date(now.getTime() + 5.5 * 3600 * 1000);
  const today = istNow.toISOString().slice(0, 10);
  if (dateStr < today) return true;
  if (dateStr > today) return false;
  return istNow.getUTCHours() >= 15 && istNow.getUTCMinutes() >= 30;
}

/** Drop incomplete/malformed candles and report data issues. */
function validateCandles(candles, cfg, now = new Date()) {
  const issues = [];
  const clean = [];
  let lastDate = '';
  for (const c of candles) {
    if (!c.date || !Number.isFinite(c.close) || !Number.isFinite(c.high) || !Number.isFinite(c.low)) {
      issues.push('missing OHLCV'); continue;
    }
    if (!isCompletedSession(c.date, now)) { issues.push(`incomplete session ${c.date}`); continue; }
    if (c.high < Math.max(c.open ?? c.close, c.close) || c.low > Math.min(c.open ?? c.close, c.close)) {
      issues.push(`abnormal OHLC on ${c.date}`); continue;
    }
    if (!Number.isFinite(c.volume) || c.volume < 0) c.volume = 0;
    if (c.date <= lastDate) { issues.push(`non-chronological candle ${c.date}`); continue; }
    lastDate = c.date;
    clean.push(c);
  }
  if (clean.length < (cfg?.minHistory || 260)) issues.push(`insufficient history (${clean.length})`);
  return { candles: clean, issues: [...new Set(issues)] };
}

function liquidityOk(candles, cfg) {
  if (!cfg.minAvgTradedValue) return true;
  const last = candles.slice(-20);
  if (!last.length) return false;
  const avgValue = last.reduce((a, c) => a + c.close * c.volume, 0) / last.length;
  return avgValue >= cfg.minAvgTradedValue;
}

async function fetchCandles(symbol, cfg, now = new Date()) {
  const url = 'https://query1.finance.yahoo.com/v8/finance/chart/' +
    encodeURIComponent(symbol) + '.NS?range=2y&interval=1d&includePrePost=false';
  const j = await getJson(url);
  const res = j?.chart?.result?.[0];
  if (!res) return { candles: [], issues: ['no data'] };
  const validated = validateCandles(toCandles(res), cfg, now);
  if (validated.candles.length && !liquidityOk(validated.candles, cfg)) {
    validated.issues.push('below minimum liquidity');
    validated.candles = [];
  }
  return validated;
}

async function fetchBenchmark(cfg, now = new Date()) {
  const url = 'https://query1.finance.yahoo.com/v8/finance/chart/' +
    encodeURIComponent('^CRSLDX') + '?range=2y&interval=1d';
  const j = await getJson(url);
  const res = j?.chart?.result?.[0];
  const idx = toCandles(res);
  const closes = idx.map(c => c.close);
  const at = (i, p) => closes.length > p ? (closes[i] / closes[i - p] - 1) * 100 : null;
  const last = closes.length - 1;
  return {
    ret1m: at(last, 21), ret3m: at(last, 63), ret6m: at(last, 126),
    asOf: idx.length ? idx[idx.length - 1].date : null,
    issue: closes.length < 130 ? 'insufficient benchmark history' : null,
  };
}

module.exports = {
  UA, YH, sleep, parseConstituents, loadUniverse, yahooSession, getJson,
  toCandles, isCompletedSession, validateCandles, liquidityOk, fetchCandles, fetchBenchmark,
};
