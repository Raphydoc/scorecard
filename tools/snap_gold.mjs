// node tools/snap_gold.mjs gold.json
// Données du Gold Terminal : marchés (Yahoo Finance), taux réels et dollar (FRED), COT désagrégé de l'or (CFTC).
// Fait pour GitHub Actions : aucune clé, données publiques. Si une série échoue, on garde l'ancienne valeur (gold.json précédent).
import fs from 'node:fs';
const [OUT = 'gold.json'] = process.argv.slice(2);
const UA = {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', 'Accept': '*/*'};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const rnd = v => v == null || !isFinite(v) ? null : +(+v).toPrecision(6);

const UAY = {'User-Agent': 'Mozilla/5.0 (scorecard-macro; GitHub Actions)', 'Accept': '*/*'};
async function fetchText(url) {
  const h = url.includes('yahoo.com') ? UAY : UA;
  for (let i = 0; i < 3; i++) {
    try { const r = await fetch(url, {headers: h, signal: AbortSignal.timeout(20000)}); if (r.ok) return await r.text(); console.error('HTTP', r.status, url); if (r.status === 404) return null; }
    catch (e) { console.error('err', e.message, url); }
    await sleep(1500 * (i + 1));
  }
  return null;
}
const NYD = new Intl.DateTimeFormat('en-CA', {timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit'});

// ---------- Yahoo : clôtures quotidiennes sur 5 ans ----------
const Y = {gold: 'GC=F', silver: 'SI=F', copper: 'HG=F', plat: 'PL=F', oil: 'CL=F', dxy: 'DX-Y.NYB', gdx: 'GDX', gdxj: 'GDXJ', gdxu: 'GDXU', gld: 'GLD', spx: '^GSPC', ndx: '^NDX', vix: '^VIX', btc: 'BTC-USD', tlt: 'TLT', cad: 'CAD=X', eur: 'EURUSD=X', jpy: 'JPY=X'};
async function yahoo(sym) {
  for (const host of ['query1', 'query2']) {
    const t = await fetchText(`https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=5y&interval=1d&includePrePost=false`);
    if (!t) continue;
    try {
      const r = JSON.parse(t).chart.result[0], q = r.indicators.quote[0], m = new Map(), v = new Map();
      r.timestamp.forEach((ts, i) => { const c = q.close[i]; if (c == null) return; const d = NYD.format(new Date(ts * 1000)); m.set(d, c); if (q.volume) v.set(d, q.volume[i]); });
      if (m.size > 100) return {c: m, v};
    } catch (e) { console.error('parse', sym, e.message); }
  }
  return null;
}

// ---------- FRED : séries quotidiennes ----------
const F = {ry10: 'DFII10', ry5: 'DFII5', be10: 'T10YIE', y10: 'DGS10', y2: 'DGS2', broad: 'DTWEXBGS', ff: 'DFEDTARU'};
async function fred(id, start) {
  const t = await fetchText(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}&cosd=${start}`);
  if (!t) return null;
  const m = new Map();
  t.trim().split('\n').slice(1).forEach(l => { const [d, v] = l.split(','); if (v && v !== '.' && isFinite(+v)) m.set(d, +v); });
  return m.size > 50 ? m : null;
}

// ---------- CFTC : rapport désagrégé de l'or (COMEX 088691), 3 ans ----------
async function cot() {
  const sel = 'report_date_as_yyyy_mm_dd,open_interest_all,m_money_positions_long_all,m_money_positions_short_all,prod_merc_positions_long,prod_merc_positions_short,swap_positions_long_all,swap__positions_short_all,other_rept_positions_long,other_rept_positions_short,nonrept_positions_long_all,nonrept_positions_short_all';
  const url = 'https://publicreporting.cftc.gov/resource/72hh-3qpy.json?' + new URLSearchParams({cftc_contract_market_code: '088691', $order: 'report_date_as_yyyy_mm_dd DESC', $limit: '160', $select: sel});
  const t = await fetchText(url);
  if (!t) return null;
  try {
    const rows = JSON.parse(t).reverse();
    if (rows.length < 20) return null;
    const n = k => rows.map(x => x[k] == null ? null : +x[k]);
    return {dates: rows.map(x => x.report_date_as_yyyy_mm_dd.slice(0, 10)), oi: n('open_interest_all'),
      mmL: n('m_money_positions_long_all'), mmS: n('m_money_positions_short_all'),
      pmL: n('prod_merc_positions_long'), pmS: n('prod_merc_positions_short'),
      swL: n('swap_positions_long_all'), swS: n('swap__positions_short_all'),
      orL: n('other_rept_positions_long'), orS: n('other_rept_positions_short'),
      nrL: n('nonrept_positions_long_all'), nrS: n('nonrept_positions_short_all')};
  } catch (e) { console.error('cot parse', e.message); return null; }
}

// ---------- ancien fichier : repli si une source tombe ----------
let old = null;
try { old = JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch (e) {}
const oldMap = k => { if (!old || !old.s || !old.s[k]) return null; const m = new Map(); old.dates.forEach((d, i) => { if (old.s[k][i] != null) m.set(d, old.s[k][i]); }); return m.size ? m : null; };

const start = new Date(Date.now() - 5 * 366 * 864e5).toISOString().slice(0, 10);
const maps = {}, fresh = {}, vol = {};
console.log('Yahoo…');
for (const [k, sym] of Object.entries(Y)) { console.log(' ', sym); const r = await yahoo(sym); if (r) { maps[k] = r.c; fresh[k] = true; if (k === 'gld') vol.gldv = r.v; } else { maps[k] = oldMap(k); fresh[k] = false; } await sleep(400); }
console.log('FRED…');
for (const [k, id] of Object.entries(F)) { console.log(' ', id); const r = await fred(id, start); maps[k] = r || oldMap(k); fresh[k] = !!r; await sleep(400); }
maps.gldv = vol.gldv || oldMap('gldv'); fresh.gldv = !!vol.gldv;

if (!maps.gold) { console.error('Or introuvable : on garde le fichier précédent.'); process.exit(1); }

// dates de base = séances de l'or ; les autres séries sont alignées (dernière valeur connue, au plus 6 jours)
const dates = [...maps.gold.keys()].sort();
const s = {};
for (const [k, m] of Object.entries(maps)) {
  if (!m) { s[k] = null; continue; }
  const keys = [...m.keys()].sort(); let j = 0, last = null, lastD = null;
  s[k] = dates.map(d => {
    while (j < keys.length && keys[j] <= d) { last = m.get(keys[j]); lastD = keys[j]; j++; }
    return lastD && (new Date(d) - new Date(lastD)) / 864e5 <= 6 ? rnd(last) : null;
  });
}
const c = await cot();
const out = {asOf: new Date().toISOString(), dates, s, cot: c || (old && old.cot) || null,
  fresh: {...fresh, cot: !!c},
  src: {yahoo: Y, fred: F, cot: 'CFTC, rapport désagrégé, or COMEX (088691)'}};
fs.writeFileSync(OUT, JSON.stringify(out));
console.log(OUT, dates.length, 'séances ;', Object.entries(out.fresh).filter(([, v]) => !v).map(([k]) => k).join(', ') || 'toutes les sources à jour');
