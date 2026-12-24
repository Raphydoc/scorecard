// node tools/snap_gold.mjs gold.json
// Données du Gold Terminal : marchés (Yahoo Finance), taux réels et nominaux (Trésor américain), COT désagrégé de l'or (CFTC).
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
const Y = {gold: 'GC=F', silver: 'SI=F', copper: 'HG=F', plat: 'PL=F', oil: 'CL=F', dxy: 'DX-Y.NYB', gdx: 'GDX', gdxj: 'GDXJ', gdxu: 'GDXU', gld: 'GLD', spx: '^GSPC', ndx: '^NDX', vix: '^VIX', btc: 'BTC-USD', tlt: 'TLT', cad: 'CAD=X', eur: 'EURUSD=X', jpy: 'JPY=X', gvz: '^GVZ'};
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

// Or et argent : contrats à terme (GC=F, SI=F). Les sources gratuites de cours au comptant (Stooq, Yahoo XAUUSD=X)
// refusent les serveurs de GitHub ; l'écart avec le XAUUSD de ta plateforme est petit (quelques dollars) et bouge peu.
// ---------- Trésor américain : courbes quotidiennes (réelle = TIPS, nominale) ----------
// Source officielle des taux que FRED republie ; FRED bloque souvent les serveurs de GitHub.
async function treasury(type, cols) {
  const out = {}; Object.keys(cols).forEach(k => out[k] = new Map());
  const y1 = new Date().getUTCFullYear();
  for (let y = y1 - 5; y <= y1; y++) {
    const t = await fetchText(`https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${y}/all?type=${type}&field_tdr_date_value=${y}&page&_format=csv`);
    if (!t) continue;
    const lines = t.trim().split(/\r?\n/), head = lines[0].split(',').map(s => s.replace(/"/g, '').trim());
    const idx = {}; for (const [k, re] of Object.entries(cols)) idx[k] = head.findIndex(x => re.test(x));
    for (const l of lines.slice(1)) {
      const c = l.split(',').map(s => s.replace(/"/g, '').trim()), m = c[0].match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
      if (!m) continue; const d = `${m[3]}-${m[1]}-${m[2]}`;
      for (const k of Object.keys(cols)) { const v = +c[idx[k]]; if (idx[k] > 0 && c[idx[k]] !== '' && isFinite(v)) out[k].set(d, v); }
    }
    await sleep(500);
  }
  for (const k of Object.keys(out)) if (out[k].size < 50) out[k] = null;
  return out;
}

// ---------- CFTC : rapport désagrégé de l'or (COMEX 088691), 3 ans ----------
async function cot() {
  const sel = 'report_date_as_yyyy_mm_dd,open_interest_all,m_money_positions_long_all,m_money_positions_short_all,prod_merc_positions_long,prod_merc_positions_short,swap_positions_long_all,swap__positions_short_all,other_rept_positions_long,other_rept_positions_short,nonrept_positions_long_all,nonrept_positions_short_all';
  const url = 'https://publicreporting.cftc.gov/resource/72hh-3qpy.json?' + new URLSearchParams({cftc_contract_market_code: '088691', $order: 'report_date_as_yyyy_mm_dd DESC', $limit: '160', $select: sel});
  const t = await fetchText(url);
  if (!t) return null;
  try {
    let rows = JSON.parse(t).reverse();
    // un seul rapport par semaine : si deux rapports sont à moins de 5 jours d'écart, on garde le plus récent
    rows = rows.filter((x, i) => i === rows.length - 1 || (new Date(rows[i + 1].report_date_as_yyyy_mm_dd) - new Date(x.report_date_as_yyyy_mm_dd)) / 864e5 >= 5);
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

const maps = {}, fresh = {}, vol = {};
console.log('Yahoo…');
const srcGold = {gold: 'contrat à terme (Yahoo GC=F)', silver: 'contrat à terme (Yahoo SI=F)'};
for (const [k, sym] of Object.entries(Y)) { console.log(' ', sym); const r = await yahoo(sym); if (r) { maps[k] = r.c; fresh[k] = true; if (k === 'gld') vol.gldv = r.v; } else { maps[k] = oldMap(k); fresh[k] = false; } await sleep(400); }
console.log('Trésor…');
const real = await treasury('daily_treasury_real_yield_curve', {ry5: /^5 ?yr$/i, ry10: /^10 ?yr$/i});
const nom = await treasury('daily_treasury_yield_curve', {y3m: /^3 ?mo$/i, y6m: /^6 ?mo$/i, y1: /^1 ?yr$/i, y2: /^2 ?yr$/i, y10: /^10 ?yr$/i});
for (const [k, m] of Object.entries({...real, ...nom})) { maps[k] = m || oldMap(k); fresh[k] = !!m; }
if (real.ry10 && nom.y10) { const m = new Map(); nom.y10.forEach((v, d) => { if (real.ry10.has(d)) m.set(d, +(v - real.ry10.get(d)).toFixed(3)); }); maps.be10 = m; fresh.be10 = true; }
else { maps.be10 = oldMap('be10'); fresh.be10 = false; }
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

// ---------- Courbe des contrats à terme de l'or (COMEX, Yahoo GCx27.CMX) ----------
// Mois actifs de l'or : février (G), avril (J), juin (M), août (Q), octobre (V), décembre (Z).
// On garde ~70 séances par contrat pour comparer la courbe d'aujourd'hui à celle d'il y a 1 semaine et 1 mois.
async function curve() {
  const code = {2: 'G', 4: 'J', 6: 'M', 8: 'Q', 10: 'V', 12: 'Z'}, now = new Date(), res = [];
  let y = now.getUTCFullYear(), m = now.getUTCMonth() + 1;
  for (let i = 0; i < 26 && res.length < 8; i++, m++) {
    if (m > 12) { m = 1; y++; }
    if (!code[m]) continue;
    const sym = `GC${code[m]}${String(y).slice(2)}.CMX`;
    const t = await fetchText(`https://query1.finance.yahoo.com/v8/finance/chart/${sym}?range=6mo&interval=1d`);
    await sleep(400);
    if (!t) continue;
    try {
      const r = JSON.parse(t).chart.result[0], q = r.indicators.quote[0], d = [], p = [];
      (r.timestamp || []).forEach((ts, k) => { const v = q.close[k]; if (v != null) { d.push(NYD.format(new Date(ts * 1000))); p.push(rnd(v)); } });
      if (p.length < 5) continue;
      res.push({sym, m: `${y}-${String(m).padStart(2, '0')}`, oi: r.meta && r.meta.openInterest || null, d: d.slice(-70), p: p.slice(-70)});
    } catch (e) { console.error('courbe', sym, e.message); }
  }
  // un contrat expiré peut encore répondre : on garde ceux qui ont coté dans les 7 derniers jours
  const last = res.reduce((a, x) => x.d[x.d.length - 1] > a ? x.d[x.d.length - 1] : a, '');
  const ok = res.filter(x => (new Date(last) - new Date(x.d[x.d.length - 1])) / 864e5 <= 7);
  console.log('courbe :', ok.map(x => x.sym).join(' ') || 'aucun contrat');
  return ok.length >= 3 ? {asOf: last, c: ok} : null;
}
const cv = await curve();
const out = {asOf: new Date().toISOString(), dates, s, cot: c || (old && old.cot) || null, curve: cv || (old && old.curve) || null,
  fresh: {...fresh, cot: !!c, curve: !!cv},
  src: {spot: srcGold, yahoo: Y, tresor: 'U.S. Treasury, courbes quotidiennes réelle et nominale', cot: 'CFTC, rapport désagrégé, or COMEX (088691)'}};
fs.writeFileSync(OUT, JSON.stringify(out));
console.log(OUT, dates.length, 'séances ;', Object.entries(out.fresh).filter(([, v]) => !v).map(([k]) => k).join(', ') || 'toutes les sources à jour');
