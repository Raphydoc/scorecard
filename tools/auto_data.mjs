// Mises à jour automatiques du Scorecard macro, sans Claude (GitHub Actions, toutes les 30 minutes)
//  · données américaines du score : réel = FRED (ou DBnomics pour l'ISM), prévision = ForexFactory (ff.json)
//  · taux 10 ans, COT, taux de la Fed, foule IG (si les pages d'IG répondent)
//  · « Pourquoi ça bouge » et recap du jour construits avec les prix et les manchettes du fil en direct
// Règle : on n'écrit une donnée que si sa source a vraiment publié une nouvelle valeur. Sinon on ne touche à rien.
import fs from 'node:fs';

const UA = {'User-Agent': 'Mozilla/5.0 (compatible; scorecard-bot; +https://raphydoc.github.io/scorecard/)'};
const NOW = new Date(), NOWISO = NOW.toISOString().replace(/\.\d+Z$/, 'Z');
const read = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } };
const D = read('data.json'); if (!D) { console.log('data.json illisible'); process.exit(1); }
const FF = read('ff.json') || {items: []}, MK = read('markets.json') || {};
const INTL = read('intl.json') || {values: {}, crowd: {}, calendar: []};
const ST = read('auto_state.json') || {};
let dataChanged = false, intlChanged = false; const log = [];
const etDate = t => new Date(t).toLocaleDateString('en-CA', {timeZone: 'America/Toronto'});
const etHour = t => { const p = new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Toronto', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'}).formatToParts(new Date(t)); return +p.find(x => x.type === 'hour').value + (+p.find(x => x.type === 'minute').value) / 60; };
const TODAY = etDate(NOW);
const r1 = (v, d) => Math.round(v * 10 ** d) / 10 ** d;

const DBG = [];
async function get(url, type = 'text', ms = 15000) {
  try { const r = await fetch(url, {headers: UA, signal: AbortSignal.timeout(ms)}); if (!r.ok) { DBG.push('HTTP ' + r.status + ' ' + url.slice(0, 90)); return null; } return type === 'json' ? r.json() : r.text(); }
  catch (e) { DBG.push('erreur ' + e.message + ' ' + url.slice(0, 90)); return null; }
}
// FRED sans clé : CSV public
const FRED_H = {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', 'Accept': 'text/csv,text/plain,*/*', 'Referer': 'https://fred.stlouisfed.org/'};
let fredCalls = 0;
// secours si FRED ne répond pas : mêmes séries, directement au Bureau of Labor Statistics (API publique sans clé)
const FRED_ALT = {CPIAUCNS: 'CUUR0000SA0', PPIFIS: 'WPSFD4', PAYEMS: 'CES0000000001', UNRATE: 'LNS14000000', JTSJOL: 'JTS000000000000000JOL'};
async function bls(sid) {
  const y = NOW.getUTCFullYear(), j = await get(`https://api.bls.gov/publicAPI/v1/timeseries/data/${sid}?startyear=${y - 3}&endyear=${y}`, 'json');
  const d = j && j.Results && j.Results.series && j.Results.series[0] && j.Results.series[0].data; if (!d) { DBG.push('BLS ' + sid + ' : ' + ((j && j.message) || 'rien')); return null; }
  return d.filter(r => /^M(0[1-9]|1[0-2])$/.test(r.period) && !isNaN(+r.value)).map(r => [`${r.year}-${r.period.slice(1)}-01`, +r.value]).sort((a, b) => a[0] < b[0] ? -1 : 1);
}
async function fred(id, start) {
  let t = null;
  for (let i = 0; i < 2 && !t; i++) {
    if (i) await new Promise(r => setTimeout(r, 4000));
    fredCalls++;
    try { const r = await fetch(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}&cosd=${start}`, {headers: FRED_H, signal: AbortSignal.timeout(20000)}); if (r.ok) t = await r.text(); else DBG.push('FRED HTTP ' + r.status + ' ' + id); }
    catch (e) { DBG.push('FRED erreur ' + e.message + ' ' + id); }
    await new Promise(r => setTimeout(r, 800));
  }
  if (!t) { const alt = FRED_ALT[id]; if (alt) { const r = await bls(alt); DBG.push(`secours BLS ${alt} : ${r ? r.length + ' valeurs, dernière ' + r[r.length - 1][0] : 'rien'}`); return r && r.length ? r : null; } return null; }
  const rows = t.trim().split('\n').slice(1).map(l => l.split(',')).filter(r => r[1] && r[1] !== '.' && !isNaN(+r[1])).map(r => [r[0], +r[1]]);
  return rows.length ? rows : null;
}
// DBnomics (ISM) : dernière valeur
async function dbn(code) {
  const j = await get(`https://api.db.nomics.world/v22/series/${code}?observations=1&format=json`, 'json'); const s = j && j.series && j.series.docs && j.series.docs[0];
  if (!s || !s.period) return null; return s.period.map((p, i) => [p.length === 7 ? p + '-01' : p, +s.value[i]]).filter(r => !isNaN(r[1]));
}
// ISM : le communiqué public du mois (« The Manufacturing PMI® registered 48.2 percent in November »)
const MOIS_EN = ['january','february','march','april','may','june','july','august','september','october','november','december'];
async function ism(kind) {
  // page du mois : …/ism-pmi-reports/pmi/<mois>/ (ou /services/<mois>/); on essaie le mois passé puis celui d'avant
  const base = 'https://www.ismworld.org/supply-management-news-and-reports/reports/ism-pmi-reports/' + (kind === 'mfg' ? 'pmi' : 'services') + '/';
  let h = null; for (const k of [1, 2]) { const mo = MOIS_EN[(NOW.getUTCMonth() - k + 12) % 12]; h = await get(base + mo + '/'); if (h) break; }
  if (!h) return null;
  const t = h.replace(/<[^>]+>/g, ' ').replace(/&reg;|®/g, '').replace(/\s+/g, ' ');
  const m = t.match(new RegExp((kind === 'mfg' ? 'Manufacturing' : 'Services') + ' PMI\\s*(?:at|registered)\\s*(\\d{2}(?:\\.\\d)?)\\s*(?:%|percent)[;,.]?\\s*(?:in\\s*)?(\\w+)?', 'i'));
  if (!m) { DBG.push('ISM ' + kind + ' : texte introuvable · ' + t.slice(t.search(/PMI/), t.search(/PMI/) + 160)); return null; }
  const mi = m[2] ? MOIS_EN.indexOf(m[2].toLowerCase()) : -1; if (mi < 0) return null;
  const y = mi > NOW.getUTCMonth() ? NOW.getUTCFullYear() - 1 : NOW.getUTCFullYear();
  const P = `${y}-${String(mi + 1).padStart(2, '0')}-01`;
  return Array.from({length: 14}, (_, i) => [i === 13 ? P : '1900-01-01', i === 13 ? +m[1] : 0]);
}
const ffNum = v => { const m = String(v || '').replace(/[<>,]/g, '').match(/^\s*(-?\d+(?:\.\d+)?)/); return m ? +m[1] : null; };

// ---------- 1. données américaines du score ----------
// calc : yoy (12 mois), mom (1 période), diff (variation), level
const US = [
  {id: 'cpi', ff: {'CPI y/y': 'yoy'}, src: ['fred', 'CPIAUCNS'], d: 1, lag: [0, 2]},
  {id: 'ppi', ff: {'PPI m/m': 'mom'}, src: ['fred', 'PPIFIS'], d: 1, lag: [0, 2], label: {mom: 'PPI MoM'}},
  {id: 'pce', ff: {'PCE Price Index y/y': 'yoy', 'PCE Price Index m/m': 'mom'}, src: ['fred', 'PCEPI'], d: 1, lag: [0, 3], label: {mom: 'PCE MoM'}},
  {id: 'retail', ff: {'Retail Sales m/m': 'mom'}, src: ['fred', 'RSAFS'], d: 1, lag: [0, 2]},
  {id: 'nfp', ff: {'Non-Farm Employment Change': 'diff'}, src: ['fred', 'PAYEMS'], d: 0, lag: [0, 2]},
  {id: 'unemp', ff: {'Unemployment Rate': 'level'}, src: ['fred', 'UNRATE'], d: 1, lag: [0, 2]},
  {id: 'claims', ff: {'Unemployment Claims': 'level'}, src: ['fred', 'ICSA'], d: 0, k: 1 / 1000, weekly: true},
  {id: 'jolts', ff: {'JOLTS Job Openings': 'level'}, src: ['fred', 'JTSJOL'], d: 2, k: 1 / 1000, lag: [1, 3]},
  {id: 'gdp', ff: {'Advance GDP q/q': 'level', 'Prelim GDP q/q': 'level', 'Final GDP q/q': 'level', 'GDP q/q': 'level'}, src: ['fred', 'A191RL1Q225SBEA'], d: 1, lag: [1, 9], rev: true},
  {id: 'adp', ff: {'ADP Non-Farm Employment Change': 'diff'}, src: ['fred', 'ADPMNUSNERSA'], d: 0, k: 1 / 1000, lag: [0, 2]},
  {id: 'pmi_mfg', ff: {'ISM Manufacturing PMI': 'level'}, src: ['ism', 'mfg'], d: 1, lag: [0, 2]},
  {id: 'pmi_srv', ff: {'ISM Services PMI': 'level'}, src: ['ism', 'srv'], d: 1, lag: [0, 2]},
];
const monthsGap = (p, d) => (+d.slice(0, 4) - +p.slice(0, 4)) * 12 + (+d.slice(5, 7) - +p.slice(5, 7));
const ffUSD = (FF.items || []).filter(x => x.country === 'USD').map(x => ({...x, t: Date.parse(x.date)})).filter(x => !isNaN(x.t));
ST.us = ST.us || {};
for (const S of US) {
  try {
    // dernière publication passée de ForexFactory pour cette donnée (4 derniers jours)
    const ev = ffUSD.filter(x => S.ff[x.title] && x.t <= NOW.getTime() && NOW - x.t < 4 * 864e5).sort((a, b) => b.t - a.t)[0];
    // on n'interroge la source que s'il y a une publication récente pas encore inscrite (moins d'appels = pas de blocage)
    if (S.src[0] === 'fred') {
      const cur0 = (D.econ.values || {})[S.id] || {};
      if (!ev || (cur0.d === etDate(ev.t) && cur0.p)) continue;
    }
    const rows = S.src[0] === 'fred' ? await fred(S.src[1], '2023-01-01') : S.src[0] === 'ism' ? await ism(S.src[1]) : await dbn(S.src[1]);
    if (!rows || rows.length < 14) { log.push(`${S.id} : source muette`); continue; }
    const calc = ev ? S.ff[ev.title] : 'level';
    const val = i => { const v = rows[i][1], k = S.k || 1;
      if (calc === 'yoy') { const j = rows.findIndex(r => r[0] === (+rows[i][0].slice(0, 4) - 1) + rows[i][0].slice(4)); return j < 0 ? null : (v / rows[j][1] - 1) * 100; }
      if (calc === 'mom') return (v / rows[i - 1][1] - 1) * 100;
      if (calc === 'diff') return (v - rows[i - 1][1]) * k;
      return v * k; };
    const n = rows.length - 1, P = rows[n][0], A0 = val(n); if (A0 == null) continue;
    const A = r1(A0, S.d);
    ST.us[S.id] = {p: P, v: A};
    if (!ev) continue;
    const d = etDate(ev.t), cur = (D.econ.values || {})[S.id] || {};
    if (cur.d === d && cur.a === A) continue;               // déjà inscrit
    if (cur.d && cur.d > d) continue;                        // plus récent déjà inscrit
    // la source doit montrer une NOUVELLE période (ou une révision pour le PIB) par rapport à la valeur inscrite;
    // si la valeur inscrite ne dit pas sa période (inscrite à la main avant), on attend 3 h après la publication
    const ok = cur.p ? (cur.p !== P || (S.rev && cur.a !== A && cur.d !== d)) : (NOW - ev.t > 3 * 36e5);
    if (!ok) { log.push(`${S.id} : en attente de la source (${S.src[1]})`); continue; }
    // garde-fou : la période publiée doit correspondre à la date de l'événement
    if (S.weekly) { if ((Date.parse(d) - Date.parse(P)) / 864e5 > 14) { log.push(`${S.id} : période ${P} trop vieille`); continue; } }
    else { const g = monthsGap(P, d); if (g < S.lag[0] || g > S.lag[1]) { log.push(`${S.id} : période ${P} hors délai (${g} mois)`); continue; } }
    const v = {a: A, f: ffNum(ev.forecast), d, u: NOWISO, p: P, src: S.src[1]};
    if (S.label && S.label[calc]) { v.label = `${S.label[calc]}`; v.note = 'Version mensuelle : ForexFactory ne publie pas de prévision annuelle'; }
    D.econ.values[S.id] = v; dataChanged = true;
    log.push(`${S.id} : ${A} (prévu ${v.f}) le ${d}, période ${P}`);
  } catch (e) { log.push(`${S.id} : erreur ${e.message}`); }
}

// ---------- 1 b. stocks de pétrole EIA (FRED WCESTUS1, milliers de barils) → intl.json us_eia ----------
try {
  const ev = ffUSD.filter(x => x.title === 'Crude Oil Inventories' && x.t <= NOW.getTime() && NOW - x.t < 6 * 864e5).sort((a, b) => b.t - a.t)[0];
  if (ev) {
    // rapport hebdomadaire de l'EIA (Weekly Petroleum Status Report, tableau 1 en CSV)
    const d = etDate(ev.t), cur = (INTL.values || {}).us_eia || {};
    let rows = null, csv = null;
    // page d'historique publique de l'EIA (WCESTUS1 = stocks commerciaux de brut, hors réserve stratégique, milliers de barils)
    const h = await get('https://www.eia.gov/dnav/pet/hist/LeafHandler.ashx?n=PET&s=WCESTUS1&f=W');
    if (h) {
      const vals = [...h.matchAll(/<td class='B3'>\s*([\d,]{5,})/g)].map(m => +m[1].replace(/,/g, ''));
      const rd = h.match(/Release Date:\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/);
      if (vals.length >= 2 && rd) rows = [[`${rd[3]}-${rd[1].padStart(2, '0')}-${rd[2].padStart(2, '0')}`, vals[vals.length - 1], vals[vals.length - 2]]];
      DBG.push('EIA : ' + (rd ? rd[0] : 'date ?') + ' · ' + vals.slice(-2).join(' → '));
    }
    if (rows) {
      const P = rows[0][0], A = r1((rows[0][1] - rows[0][2]) / 1000, 1);   // P = date de publication de l'EIA
      const gap = Math.abs(Date.parse(d) - Date.parse(P)) / 864e5;
      if (cur.d !== d && gap <= 1) {
        INTL.values = INTL.values || {}; INTL.values.us_eia = {a: A, f: ffNum(ev.forecast), d, u: NOWISO, p: P, src: 'EIA WPSR'}; intlChanged = true; log.push(`EIA : ${A} M (prévu ${ffNum(ev.forecast)})`);
      }
    }
  }
} catch (e) { log.push('EIA : erreur ' + e.message); }

// ---------- 1 c. données étrangères (sources officielles gratuites) → intl.json ----------
// prévision = ForexFactory; réel = Eurostat (zone euro), ONS (Royaume-Uni), Statistique Canada
const MON = {JAN:1, FEB:2, MAR:3, APR:4, MAY:5, JUN:6, JUL:7, AUG:8, SEP:9, OCT:10, NOV:11, DEC:12};
const isoP = p => /^\d{4}-\d{2}$/.test(p) ? p + '-01' : /^\d{4}-Q\d$/.test(p) ? `${p.slice(0, 4)}-${String((+p.slice(6) - 1) * 3 + 1).padStart(2, '0')}-01` : p.slice(0, 10);
async function eurostat(ds, q, pick) {
  // zone euro : code EA (composition changeante), sinon EA21 / EA20
  for (const g of ['EA', 'EA21', 'EA20']) { const r = await eurostat1(ds, q.replace('geo=EA', 'geo=' + g), pick); if (r) return r; }
  return null;
}
async function eurostat1(ds, q, pick) {
  const j = await get(`https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/${ds}?format=JSON&lang=EN&sinceTimePeriod=2024-01&${q}`, 'json', 25000);
  if (!j || !j.id || !j.dimension) { DBG.push('Eurostat ' + ds + ' : vide'); return null; }
  const ids = j.id, size = j.size, stride = ids.map((_, i) => size.slice(i + 1).reduce((a, b) => a * b, 1));
  const sel = {}; ids.forEach((d, i) => { if (d !== 'time') { const cat = j.dimension[d].category; const keys = Object.keys(cat.index);
    let k = keys[0]; if (pick && pick[d]) { k = keys.find(x => pick[d].test(cat.label[x] || x)) || null; if (!k) DBG.push(`Eurostat ${ds} : ${d} introuvable (${keys.slice(0, 6).map(x => cat.label[x]).join(' / ')})`); }
    sel[d] = k == null ? null : cat.index[k]; } });
  if (Object.values(sel).some(v => v == null)) return null;
  const tc = j.dimension.time.category.index, ti = ids.indexOf('time');
  const rows = Object.keys(tc).sort().map(t => { let idx = 0; ids.forEach((d, i) => { idx += (d === 'time' ? tc[t] : sel[d]) * stride[i]; }); const v = j.value[idx]; return v == null ? null : [isoP(t), +v]; }).filter(Boolean);
  return rows.length ? rows : null;
}
async function ons(uri, mid) {  // mid : moyenne sur 3 mois étiquetée par le mois du milieu (ex. « SEP » = août à octobre) → on garde le dernier mois
  const t = await get('https://www.ons.gov.uk/generator?format=csv&uri=' + uri, 'text', 20000); if (!t) return null;
  const rows = t.split(/\r?\n/).map(l => l.match(/^"(\d{4}) ([A-Z]{3})(?:-([A-Z]{3}))?","(-?[\d.]+)"/)).filter(Boolean)
    .map(m => { let y = +m[1], mo = MON[m[3] || m[2]]; if (m[3] && MON[m[3]] < MON[m[2]]) y += 0; if (mid) { mo += 1; if (mo > 12) { mo = 1; y += 1; } } return [`${y}-${String(mo).padStart(2, '0')}-01`, +m[4]]; });
  return rows.length ? rows : null;
}
async function statcan(vec) {
  try { const r = await fetch('https://www150.statcan.gc.ca/t1/wds/rest/getDataFromVectorsAndLatestNPeriods', {method: 'POST', headers: {...UA, 'Content-Type': 'application/json'}, body: JSON.stringify([{vectorId: vec, latestN: 15}]), signal: AbortSignal.timeout(20000)});
    if (!r.ok) { DBG.push('StatCan HTTP ' + r.status); return null; } const j = await r.json(), o = j && j[0] && j[0].object;
    const rows = (o && o.vectorDataPoint || []).map(p => [p.refPer.slice(0, 10), +p.value]).filter(x => !isNaN(x[1])); return rows.length ? rows : null;
  } catch (e) { DBG.push('StatCan erreur ' + e.message); return null; }
}
const EA = 'geo=EA';
// --- Australie, Suisse, Japon, Nouvelle-Zélande, Chine : pages et API officielles ---
const BH = {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', 'Accept': 'text/html,application/xhtml+xml,text/csv,*/*'};
async function page(url, enc) {
  for (let i = 0; i < 2; i++) {
    try { const r = await fetch(url, {headers: BH, signal: AbortSignal.timeout(25000)}); if (!r.ok) { DBG.push('HTTP ' + r.status + ' ' + url.slice(0, 90)); return null; }
      return enc === 'buf' ? Buffer.from(await r.arrayBuffer()) : enc ? new TextDecoder(enc).decode(await r.arrayBuffer()) : await r.text(); }
    catch (e) { if (i) DBG.push('erreur ' + e.message + ' ' + url.slice(0, 90)); else await new Promise(r => setTimeout(r, 5000)); }
  }
  return null;
}
import {createRequire} from 'node:module';
const req = createRequire(import.meta.url);
const lib = n => { try { return req(n); } catch (e) { DBG.push('module manquant : ' + n); return null; } };
async function jpTokyo() {  // IPC de Tokyo : la période est sur la page, les chiffres dans le PDF du mois
  const h = await page('https://www.stat.go.jp/data/cpi/sokuhou/tsuki/index-t.html', 'shift_jis'); const p = h && txt(h).match(/(\d{4})年（令和\d+年）(\d{1,2})月分/); if (!p) { DBG.push('Tokyo : période introuvable'); return null; }
  const pdf = lib('pdf-parse/lib/pdf-parse.js'), b = pdf && await page('https://www.stat.go.jp/data/cpi/sokuhou/tsuki/pdf/kubu.pdf', 'buf'); if (!b) return null;
  const x = (await pdf(b, {max: 2})).text.replace(/\s+/g, ' '), m = x.match(/生鮮食品を除く総合指数\s*は\s*[\d.]+\s*前年同月比は\s*(-?[\d.]+)\s*[％%]\s*の\s*(上昇|下落)/);
  if (!m) { DBG.push('Tokyo : chiffre introuvable dans le PDF'); return null; }
  return [[ym(p[1], +p[2]), (m[2] === '下落' ? -1 : 1) * +m[1]]];
}
const txt = s => s.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const ym = (y, m) => `${y}-${String(m).padStart(2, '0')}-01`;
const MEN = {jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12};
async function absLF(measure) {  // ABS, enquête sur la population active (désaisonnalisé)
  const t = await page(`https://data.api.abs.gov.au/rest/data/ABS,LF/${measure}.3.1599.20.AUS.M?startPeriod=${NOW.getUTCFullYear() - 2}-01&format=csvfilewithlabels`); if (!t) return null;
  const L = t.trim().split('\n'), h = L[0].split(','), iT = h.indexOf('TIME_PERIOD'), iV = h.indexOf('OBS_VALUE');
  const rows = L.slice(1).map(l => l.split(',')).filter(c => c[iV] && !isNaN(+c[iV])).map(c => [c[iT] + '-01', +c[iV]]).sort((a, b) => a[0] < b[0] ? -1 : 1);
  return rows.length ? rows : null;
}
async function absCPI() {  // ABS, IPC mensuel : variation annuelle
  const t = await page('https://www.abs.gov.au/statistics/economy/price-indexes-and-inflation/consumer-price-index-australia/latest-release'); if (!t) return null;
  const x = txt(t), i = x.indexOf('Annual change (%)'); if (i < 0) { DBG.push('ABS IPC : tableau introuvable'); return null; }
  const seg = x.slice(i, x.indexOf('All groups CPI', i + 20) > 0 ? x.indexOf('All groups CPI', i + 20) : i + 3000);
  const rows = [...seg.matchAll(/([A-Z][a-z]{2})-(\d{2}) (-?\d+\.\d)(?: (-?\d+\.\d))?/g)].filter(m => m[4] != null).map(m => [ym(2000 + +m[2], MEN[m[1].toLowerCase()]), +m[4]]);
  return rows.length ? rows : null;
}
const MDE = {januar: 1, februar: 2, 'märz': 3, april: 4, mai: 5, juni: 6, juli: 7, august: 8, september: 9, oktober: 10, november: 11, dezember: 12};
async function bfsCPI(kind) {  // Office fédéral de la statistique (Suisse) : IPC
  const t = await page('https://www.bfs.admin.ch/bfs/de/home/statistiken/preise/landesindex-konsumentenpreise.html'); if (!t) return null;
  const m = txt(t).match(/\(LIK\) (stieg|sank|blieb) im (\S+) (\d{4}) im Vergleich zum Vormonat (?:um ([+-]?\d+,\d)\s?%|unver\S*)[\s\S]{0,200}?Teuerung ([+-]?\d+,\d)\s?%/);
  if (!m) { DBG.push('OFS IPC : texte introuvable'); return null; }
  const P = ym(m[3], MDE[m[2].toLowerCase()]); if (!MDE[m[2].toLowerCase()]) return null;
  const mom = m[4] ? (m[1] === 'sank' ? -1 : 1) * Math.abs(+m[4].replace(',', '.')) : 0, yoy = +m[5].replace(',', '.');
  return [[P, kind === 'mom' ? mom : yoy]];
}
async function nbsPMI() {  // Bureau national des statistiques de Chine : PMI manufacturier officiel
  const L = await page('https://www.stats.gov.cn/english/PressRelease/'); if (!L) return null;
  const a = [...L.matchAll(/href="([^"]+)"[^>]*>([^<]*Purchasing Managers[^<]*?for (\w+) (\d{4}))/g)][0]; if (!a) { DBG.push('NBS : lien PMI introuvable'); return null; }
  const t = await page(new URL(a[1], 'https://www.stats.gov.cn/english/PressRelease/').href); if (!t) return null;
  const m = txt(t).match(/manufacturing industry was (\d+(?:\.\d+)?)\s?%/); const mo = MEN[a[3].slice(0, 3).toLowerCase()];
  return m && mo ? [[ym(a[4], mo), +m[1]]] : null;
}
async function jpPage(url, re) {  // Bureau des statistiques du Japon (pages en japonais, Shift-JIS)
  const t = await page(url, 'shift_jis'); if (!t) return null; const x = txt(t);
  const p = x.match(/(\d{4})年（令和\d+年）(\d{1,2})月分/), m = x.match(re);
  if (!p || !m) { DBG.push('Japon : texte introuvable ' + url.slice(-30) + ' ' + (p ? '' : 'période ') + (m ? '' : 'valeur')); return null; }
  return [[ym(p[1], +p[2]), (m[2] === '下落' ? -1 : 1) * +m[1]]];
}
async function esriGDP() {  // Cabinet Office du Japon : PIB réel désaisonnalisé, variation trimestrielle
  const top = await page('https://www.esri.cao.go.jp/en/sna/sokuhou/sokuhou_top.html'); const a = top && top.match(/href="([^"]*gdemenuea\.html)"/); if (!a) { DBG.push('ESRI : menu introuvable'); return null; }
  const menuUrl = new URL(a[1], 'https://www.esri.cao.go.jp/en/sna/sokuhou/sokuhou_top.html').href, menu = await page(menuUrl);
  const c = menu && menu.match(/href="([^"]*ritu-jk\d+\.csv)"/); if (!c) { DBG.push('ESRI : fichier introuvable'); return null; }
  const t = await page(new URL(c[1], menuUrl).href, 'shift_jis'); if (!t) return null;
  let y = null; const rows = [];
  for (const l of t.split(/\r?\n/)) { const f = l.split(','); const m = f[0].match(/^(?:(\d{4})\/)?\s*(\d{1,2})-\s*(\d{1,2})\.$/); if (!m) continue; if (m[1]) y = +m[1]; const v = parseFloat(f[1]); if (y && !isNaN(v)) rows.push([ym(y, +m[2]), v]); }
  return rows.length ? rows : null;
}
async function nzRel(kind) {  // Stats NZ : communiqué trimestriel (IPC ou marché du travail)
  const Q = [['march', 3], ['june', 6], ['september', 9], ['december', 12]], y0 = NOW.getUTCFullYear(), cand = [];
  for (const y of [y0, y0 - 1]) for (const [q, m] of Q.slice().reverse()) if (Date.parse(ym(y, m)) < NOW.getTime() - 15 * 864e5) cand.push([q, y, m]);
  for (const [q, y, m] of cand.slice(0, 3)) {
    const slug = kind === 'cpi' ? 'consumers-price-index' : 'labour-market-statistics';
    const t = await page(`https://www.stats.govt.nz/information-releases/${slug}-${q}-${y}-quarter/`); if (!t) continue;
    const x = t.replace(/\\u2013/g, '-').replace(/&quot;/g, '"');
    let v = null;
    if (kind === 'cpi') { const d = (x.match(/<meta name="description" content="([^"]*)"/) || [])[1] || ''; const r = d.match(/(increased|decreased|rose|fell|was unchanged)(?: by)? (\d+(?:\.\d+)?) percent in the \w+ \d{4} quarter/) || (/unchanged/.test(d) ? [0, 'unchanged', '0'] : null); if (r) v = (/decreas|fell/.test(r[1]) ? -1 : 1) * +r[2]; }
    else {  // emploi : fichier Excel de l'enquête (tableau 1, total désaisonnalisé), variation trimestrielle
      const u = (x.replace(/\\\//g, '/').match(/\/assets\/[^"]*household-labour-force-survey-[a-z]+-\d{4}-quarter\.xlsx/) || [])[0];
      const XLSX = lib('xlsx'), b = u && XLSX && await page('https://www.stats.govt.nz' + u, 'buf');
      if (b) { const R = XLSX.utils.sheet_to_json(XLSX.read(b).Sheets['Table 7'], {header: 1});  // tableau 7 : variation trimestrielle officielle (%, colonne S1A3SPC)
        const ref = R.find(r => String(r[0] || '').startsWith('Series ref')) || [], c = ref.findIndex(x => String(x || '').trim() === 'S1A3SPC');
        const E = R.filter(r => /^[A-Z][a-z]{2}$/.test(String(r[1] || '').trim()) && r[c] !== '' && r[c] != null && !isNaN(+r[c])).map(r => +r[c]);
        if (c > 0 && E.length) v = E[E.length - 1]; else DBG.push('Stats NZ emploi : tableau illisible'); }
      else DBG.push('Stats NZ emploi : fichier introuvable'); }
    if (v != null) return [[ym(y, m - 2), v]];
  }
  return null;
}
const FX = [
  {k: 'eu_cpi', c: 'EUR', ff: {'CPI Flash Estimate y/y': 'level'}, get: () => eurostat('prc_hicp_minr', EA + '&unit=RCH_A', {coicop18: /^(all-items( hicp)?|total)$/i, coicop: /^(all-items( hicp)?|total)$/i}), d: 1, lag: [0, 1]},
  {k: 'eu_core', c: 'EUR', ff: {'Core CPI Flash Estimate y/y': 'level'}, get: () => eurostat('prc_hicp_minr', EA + '&unit=RCH_A', {coicop18: /excluding energy,? food,? alcohol/i, coicop: /excluding energy,? food,? alcohol/i}), d: 1, lag: [0, 1]},
  {k: 'eu_unemp', c: 'EUR', ff: {'Unemployment Rate': 'level'}, get: () => eurostat('une_rt_m', EA + '&s_adj=SA&age=TOTAL&sex=T&unit=PC_ACT'), d: 1, lag: [1, 2]},
  {k: 'eu_gdp', c: 'EUR', ff: {'Flash GDP q/q': 'level', 'Prelim Flash GDP q/q': 'level', 'Revised GDP q/q': 'level', 'GDP q/q': 'level'}, get: () => eurostat('namq_10_gdp', EA + '&unit=CLV_PCH_PRE&s_adj=SCA&na_item=B1GQ'), d: 1, lag: [1, 6], rev: true},
  {k: 'gb_cpi', c: 'GBP', ff: {'CPI y/y': 'level'}, get: () => ons('/economy/inflationandpriceindices/timeseries/d7g7/mm23'), d: 1, lag: [1, 2]},
  {k: 'gb_unemp', c: 'GBP', ff: {'Unemployment Rate': 'level'}, get: () => ons('/employmentandlabourmarket/peoplenotinwork/unemployment/timeseries/mgsx/lms', true), d: 1, lag: [1, 3]},
  {k: 'ca_cpi', c: 'CAD', ff: {'CPI y/y': 'yoy', 'CPI m/m': 'mom'}, get: () => statcan(41690973), d: 1, lag: [1, 2], label: {mom: 'Inflation (CPI) MoM'}},
  {k: 'ca_jobs', c: 'CAD', ff: {'Employment Change': 'diff'}, get: () => statcan(2062811), d: 1, lag: [0, 2]},
  {k: 'ca_unemp', c: 'CAD', ff: {'Unemployment Rate': 'level'}, get: () => statcan(2062815), d: 1, lag: [0, 2]},
  {k: 'ca_gdp', c: 'CAD', ff: {'GDP m/m': 'mom'}, get: () => statcan(65201210), d: 1, lag: [1, 3]},
  {k: 'gb_gdp', c: 'GBP', ff: {'GDP m/m': 'level'}, get: () => ons('/economy/grossdomesticproductgdp/timeseries/ecyx/mgdp'), d: 1, lag: [1, 3]},
  {k: 'au_cpi', c: 'AUD', ff: {'CPI y/y': 'level', 'Monthly CPI Indicator y/y': 'level'}, re: /CPI y\/y/, get: () => absCPI(), d: 1, lag: [0, 2], src: 'ABS', one: true},
  {k: 'au_jobs', c: 'AUD', ff: {'Employment Change': 'diff'}, get: () => absLF('M3'), d: 1, lag: [0, 2], src: 'ABS'},
  {k: 'au_unemp', c: 'AUD', ff: {'Unemployment Rate': 'level'}, get: () => absLF('M13'), d: 1, lag: [0, 2], src: 'ABS'},
  {k: 'ch_cpi', c: 'CHF', ff: {'CPI y/y': 'level', 'CPI m/m': 'mom'}, get: c => bfsCPI(c), d: 1, lag: [0, 2], src: 'OFS (Suisse)', one: true, label: {mom: 'Inflation (CPI) MoM'}},
  {k: 'jp_cpi', c: 'JPY', ff: {'National Core CPI y/y': 'level'}, re: /National.*CPI y\/y/, get: () => jpPage('https://www.stat.go.jp/data/cpi/sokuhou/tsuki/index-z.html', /生鮮食品を除く総合指数\s*は\s*[\d.]+\s*前年同月比は\s*(-?[\d.]+)\s*[％%]\s*の(上昇|下落)/), d: 1, lag: [0, 2], src: 'Bureau des statistiques du Japon', one: true},
  {k: 'jp_tokyo', c: 'JPY', ff: {'Tokyo Core CPI y/y': 'level'}, re: /Tokyo.*CPI y\/y/, get: () => jpTokyo(), d: 1, lag: [0, 1], src: 'Bureau des statistiques du Japon', one: true},
  {k: 'jp_unemp', c: 'JPY', ff: {'Unemployment Rate': 'level'}, get: () => jpPage('https://www.stat.go.jp/data/roudou/sokuhou/tsuki/index.html', /完全失業率（季節調整値）は\s*(\d+(?:\.\d+)?)\s*[％%]()/), d: 1, lag: [0, 2], src: 'Bureau des statistiques du Japon', one: true},
  {k: 'jp_gdp', c: 'JPY', ff: {'Prelim GDP q/q': 'level', 'Final GDP q/q': 'level', 'GDP q/q': 'level'}, get: () => esriGDP(), d: 1, lag: [1, 6], rev: true, src: 'Cabinet Office (Japon)'},
  {k: 'nz_cpi', c: 'NZD', ff: {'CPI q/q': 'level'}, get: () => nzRel('cpi'), d: 1, lag: [1, 6], src: 'Stats NZ', one: true},
  {k: 'nz_jobs', c: 'NZD', ff: {'Employment Change q/q': 'level'}, get: () => nzRel('jobs'), d: 1, lag: [1, 6], src: 'Stats NZ', one: true},
  {k: 'cn_pmi', c: 'CNY', ff: {'Manufacturing PMI': 'level'}, re: /^(NBS )?Manufacturing PMI/, get: () => nbsPMI(), d: 1, lag: [0, 1], src: 'NBS (Chine)', one: true},
];
ST.fx = ST.fx || {};
for (const S of FX) {
  try {
    const ev = (FF.items || []).filter(x => x.country === S.c && (S.ff[x.title] || (S.re && S.re.test(x.title)))).map(x => ({...x, t: Date.parse(x.date)})).filter(x => x.t <= NOW.getTime() && NOW - x.t < 5 * 864e5).sort((a, b) => b.t - a.t)[0];
    // les sources lentes (pages) ne sont lues que s'il y a une publication récente, ou une fois aux 6 h pour le suivi
    if ((S.one || S.src) && !ev && ST.fx[S.k] && ST.fx[S.k].at && NOW - ST.fx[S.k].at < 6 * 36e5) continue;
    const calc = ev ? (S.ff[ev.title] || 'level') : 'level';
    const rows = await S.get(calc); if (!rows || rows.length < (S.one ? 1 : 2)) { log.push(`${S.k} : source muette`); continue; }
    const n = rows.length - 1, P = rows[n][0];
    let v = rows[n][1];
    if (S.one) {}
    else if (calc === 'yoy') { const j = rows.findIndex(r => r[0] === (+P.slice(0, 4) - 1) + P.slice(4)); v = j < 0 ? null : (v / rows[j][1] - 1) * 100; }
    else if (calc === 'mom') v = (v / rows[n - 1][1] - 1) * 100; else if (calc === 'diff') v = v - rows[n - 1][1];
    if (v == null) continue; const A = r1(v, S.d);
    ST.fx[S.k] = {p: P, v: A, at: NOW.getTime()};
    if (!ev) continue;
    const d = etDate(ev.t), cur = (INTL.values || {})[S.k] || {};
    if (cur.d === d && cur.a === A) continue; if (cur.d && cur.d > d) continue;
    const curP = /^\d{4}-\d{2}-\d{2}$/.test(cur.p || '') ? cur.p : null;
    const ok = curP ? (curP !== P || (S.rev && cur.a !== A && cur.d !== d)) : (NOW - ev.t > 3 * 36e5);
    if (!ok) { log.push(`${S.k} : en attente de la source`); continue; }
    const g = monthsGap(P, d); if (g < S.lag[0] || g > S.lag[1]) { log.push(`${S.k} : période ${P} hors délai (${g} mois)`); continue; }
    const o = {a: A, f: ffNum(ev.forecast), d, u: NOWISO, p: P, src: S.src || (S.c === 'EUR' ? 'Eurostat' : S.c === 'GBP' ? 'ONS' : 'Statistique Canada')};
    if (S.label && S.label[calc]) o.label = S.label[calc];
    INTL.values = INTL.values || {}; INTL.values[S.k] = o; intlChanged = true; log.push(`${S.k} : ${A} (prévu ${o.f}) le ${d}, période ${P}`);
  } catch (e) { log.push(`${S.k} : erreur ${e.message}`); }
}

// ---------- 2. taux 10 ans (direction sur 5 séances, calculée chaque heure dans markets.json) ----------
if (MK.y10 && MK.y10.dir && MK.asOf && NOW - Date.parse(MK.asOf) < 3 * 36e5 && D.econ.yield10y !== MK.y10.dir) { D.econ.yield10y = MK.y10.dir; dataChanged = true; log.push('taux 10 ans : ' + MK.y10.dir); }

// ---------- 3. COT (copie officielle CFTC dans live.cot) ----------
const A16 = ['xauusd', 'xagusd', 'nasdaq', 'spx500', 'us30', 'rut', 'usd', 'usoil', 'btcusd', 'eurusd', 'usdjpy', 'usdcad', 'gbpusd', 'audusd', 'usdchf', 'nzdusd'];
const COT = (D.live || {}).cot || {};
for (const a of A16) {
  const r = COT[a]; if (!Array.isArray(r) || r.length < 2) continue;
  const pc = x => x[1] / (x[1] + x[2]) * 100, l = r1(pc(r[r.length - 1]), 2), c = r1(pc(r[r.length - 1]) - pc(r[r.length - 2]), 2);
  const A = D.assets[a] = D.assets[a] || {};
  if (A.cotLong !== l || A.cotChange !== c) { A.cotLong = l; A.cotChange = c; A.uCot = NOWISO; dataChanged = true; log.push(`COT ${a} : ${l} %`); }
}

// ---------- 4. foule IG (pages publiques d'IG; si IG bloque, on garde les anciennes valeurs) ----------
const IG = {xauusd: 'commodities/markets-commodities/gold', xagusd: 'commodities/markets-commodities/silver', nasdaq: 'indices/markets-indices/us-tech-100', spx500: 'indices/markets-indices/us-spx-500',
  us30: 'indices/markets-indices/wall-street', rut: 'indices/markets-indices/russell-2000', usoil: 'commodities/markets-commodities/us-light-crude', btcusd: 'forex/markets-forex/bitcoin-1',
  eurusd: 'forex/markets-forex/eur-usd', usdjpy: 'forex/markets-forex/usd-jpy', usdcad: 'forex/markets-forex/usd-cad', gbpusd: 'forex/markets-forex/gbp-usd', audusd: 'forex/markets-forex/aud-usd',
  usdchf: 'forex/markets-forex/usd-chf', nzdusd: 'forex/markets-forex/nzd-usd', eurgbp: 'forex/markets-forex/eur-gbp', eurjpy: 'forex/markets-forex/eur-jpy', eurchf: 'forex/markets-forex/eur-chf',
  eurcad: 'forex/markets-forex/eur-cad', euraud: 'forex/markets-forex/eur-aud', gbpaud: 'forex/markets-forex/gbp-aud',
  sox: 'shares/markets-shares/ishares-phlx-semiconductor-etf', gdx: 'shares/markets-shares/market-vectors-gold-miners-etf-GDX-US'};
const igH = etHour(NOW), igDue = !ST.igAt || NOW - Date.parse(ST.igAt) > 3 * 36e5; // au plus toutes les 3 heures
if (igDue) {
  ST.igAt = NOWISO; let got = 0;
  for (const [a, path] of Object.entries(IG)) {
    let pct = null;
    for (const ed of ['en', 'uk', 'en-ch']) {
      const h = await get(`https://www.ig.com/${ed}/${path}`, 'text', 12000); if (!h) continue;
      const m = h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').match(/(\d{1,3})\s*%\s*of client accounts are\s*(long|short)/i);
      if (m) { pct = m[2].toLowerCase() === 'long' ? +m[1] : 100 - +m[1]; break; }
    }
    if (pct == null || pct < 0 || pct > 100) continue; got++;
    if (A16.includes(a)) { const A = D.assets[a] = D.assets[a] || {}; if (A.crowdLong !== pct) { A.crowdLong = pct; A.uCrowd = NOWISO; dataChanged = true; } }
    else { INTL.crowd = INTL.crowd || {}; if (!INTL.crowd[a] || INTL.crowd[a].long !== pct) { INTL.crowd[a] = {long: pct, u: NOWISO}; intlChanged = true; } }
  }
  if (D.assets.eurusd && D.assets.eurusd.crowdLong != null) { const v = 100 - D.assets.eurusd.crowdLong, U = D.assets.usd = D.assets.usd || {}; if (U.crowdLong !== v) { U.crowdLong = v; U.uCrowd = NOWISO; dataChanged = true; } }
  log.push(`foule IG : ${got}/${Object.keys(IG).length} pages lues`);
}

// ---------- 5. Fed : fourchette cible (FRED) et calendrier officiel ----------
const FOMC = ['2027-01-27', '2027-03-17', '2027-04-28', '2027-06-09', '2027-07-28', '2027-09-15', '2027-11-17', '2028-01-26'];
const fedDue = FOMC.concat(['2026-12-09']).some(d => { const g = (Date.parse(TODAY) - Date.parse(d)) / 864e5; return g >= 0 && g <= 2; }) || !ST.fedT || NOW - ST.fedT > 6 * 36e5;
if (fedDue) try {
  ST.fedT = NOW.getTime();
  let lo = await fred('DFEDTARL', '2026-06-01'), hi = lo && await fred('DFEDTARU', '2026-06-01');
  if (!lo || !hi) { // secours : Fed de New York (taux effectif + fourchette cible)
    const j = await get('https://markets.newyorkfed.org/api/rates/unsecured/effr/last/120.json', 'json'); const R = ((j || {}).refRates || []).filter(r => r.targetRateFrom != null).map(r => [r.effectiveDate, r.targetRateFrom, r.targetRateTo]).sort((a, b) => a[0] < b[0] ? -1 : 1);
    DBG.push('secours Fed NY : ' + R.length + ' jours' + (R.length ? ', dernier ' + R[R.length - 1].join(' ') : ''));
    if (R.length) { lo = R.map(r => [r[0], r[1]]); hi = R.map(r => [r[0], r[2]]); }
  }
  if (lo && hi) {
    const F = D.fed = D.fed || {}, L = lo[lo.length - 1], H = hi[hi.length - 1];
    const fr = v => v.toFixed(2).replace('.', ',') + ' %', rate = `${fr(L[1])} – ${fr(H[1])}`;
    if (F.rate !== rate) {
      const prevHi = hi.filter(r => r[0] < H[0] && r[1] !== H[1]).pop(), chg = prevHi ? Math.round((H[1] - prevHi[1]) * 100) : 0;
      const day = hi.find(r => r[1] === H[1] && r[0] > (prevHi ? prevHi[0] : '0'));
      F.rate = rate; F.last = {date: day ? day[0] : H[0], text: chg > 0 ? `Hausse de ${chg} pb` : chg < 0 ? `Baisse de ${-chg} pb` : 'Taux inchangé'};
      F.probs = null; F.prevProbs = null; F.source = 'Fed (FRED)'; dataChanged = true; log.push('Fed : ' + rate);
    }
    // probabilités CME FedWatch : plus lues automatiquement; on les retire quand elles ont plus de 3 jours (elles induiraient en erreur)
    if (F.probs && (!F.asOf || (Date.parse(TODAY) - Date.parse(F.asOf)) / 864e5 > 3)) { F.probs = null; F.prevProbs = null; dataChanged = true; log.push('Fed : anciennes probabilités retirées'); }
    const nx = FOMC.find(d => d >= TODAY);
    if (nx && F.next !== nx) { F.next = nx; F.events = FOMC.filter(d => d >= TODAY).slice(0, 3).map(d => ({date: d, name: 'Décision + conférence de presse'})); if (F.probs && F.asOf && F.asOf < (F.last || {}).date) F.probs = null; dataChanged = true; }
  }
} catch (e) { log.push('Fed : erreur ' + e.message); }

// ---------- 5 b. résultats d'entreprises (Nasdaq.com : calendrier, BPA prévu et réel; Yahoo : réaction de l'action) ----------
const NQH = {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', 'Accept': 'application/json, text/plain, */*', 'Origin': 'https://www.nasdaq.com', 'Referer': 'https://www.nasdaq.com/'};
async function nq(path) { try { const r = await fetch('https://api.nasdaq.com/api/' + path, {headers: NQH, signal: AbortSignal.timeout(15000)}); if (!r.ok) { DBG.push('Nasdaq HTTP ' + r.status + ' ' + path); return null; } return await r.json(); } catch (e) { DBG.push('Nasdaq erreur ' + e.message); return null; } }
const AI_T = new Set('NVDA AMD AVGO MRVL MU TSM ASML AMAT LRCX KLAC ARM QCOM INTC CBRS MSFT GOOGL GOOG AMZN META ORCL CRWV NBIS DELL SMCI HPE CSCO ANET VRT PLTR SNOW NOW CRM ADBE AAPL TSLA'.split(' '));
const DOW_T = new Set('AAPL AMGN AMZN AXP BA CAT CRM CSCO CVX DIS GS HD HON IBM JNJ JPM KO MCD MMM MRK MSFT NKE NVDA PG SHW TRV UNH V VZ WMT'.split(' '));
const NAS_BIG = new Set('NVDA AAPL MSFT AMZN GOOGL GOOG META AVGO TSLA COST NFLX AMD ASML MU QCOM INTC ADBE CSCO PLTR AMAT LRCX KLAC MRVL ARM PANW CRWD'.split(' '));
const money = v => { const x = +String(v || '').replace(/[$,]/g, ''); return isNaN(x) || String(v || '').trim() === '' || /N\/A/i.test(v) ? null : x; };
try {
  const dueE = !ST.earnAt || NOW - Date.parse(ST.earnAt) > 3 * 36e5;
  if (dueE) {
    ST.earnAt = NOWISO;
    const cal = D.calendar = D.calendar || [];
    const tick = it => (String(it.name || '').match(/\(([A-Z.]{1,6})\)\s*$/) || [])[1];
    // jours ouvrables : 3 derniers jours, aujourd'hui et les 8 suivants
    const days = []; for (let k = -3; k <= 10; k++) { const t = new Date(NOW.getTime() + k * 864e5); const wd = new Date(t.toLocaleString('en-US', {timeZone: 'America/Toronto'})).getDay(); if (wd >= 1 && wd <= 5) days.push(etDate(t)); }
    let added = 0, filled = 0;
    for (const day of days) {
      const j = await nq('calendar/earnings?date=' + day); const rows = j && j.data && j.data.rows; if (!Array.isArray(rows)) continue;
      for (const r of rows) {
        const sym = String(r.symbol || '').toUpperCase(), cap = money(r.marketCap);
        if (!sym || !((cap && cap >= 100e9) || (AI_T.has(sym) && cap && cap >= 20e9))) continue;
        let it = cal.find(x => x.kind === 'earn' && tick(x) === sym && Math.abs(Date.parse(x.date) - Date.parse(day)) <= 4 * 864e5);
        const pre = /pre-market/.test(r.time || ''), post = /after-hours/.test(r.time || '');
        if (!it) {
          const nm = String(r.name || sym).replace(/,? (Inc|Corporation|Corp|Co|Ltd|plc|N\.V\.|Holdings|Incorporated|Company|Platforms|Technologies)\.?$/i, '').replace(/,? (Inc|Corp|Co)\.?$/i, '');
          const assets = {spx500: 1}; if (NAS_BIG.has(sym)) assets.nasdaq = AI_T.has(sym) ? 2 : 1; if (DOW_T.has(sym)) assets.us30 = 1; if (sym === 'NVDA') { assets.nasdaq = 2; assets.spx500 = 2; assets.btcusd = 1; }
          it = {date: day, time: pre ? '07:00' : '16:05', id: null, kind: 'earn', ai: AI_T.has(sym), name: `Résultats ${nm} (${sym})`, note: pre ? 'Avant l’ouverture' : post ? 'Après la clôture' : 'Heure à confirmer', assets, epsF: money(r.epsForecast), epsA: null, revF: null, revA: null, move: null, src: 'Nasdaq'};
          cal.push(it); added++;
        } else {
          if (it.date !== day) it.date = day;
          if (it.epsF == null && money(r.epsForecast) != null) it.epsF = money(r.epsForecast);
        }
        // BPA réel : dans le calendrier du jour passé (champ eps) sinon dans le tableau des surprises
        if (it.epsA == null && day <= TODAY) {
          let a = money(r.eps);
          if (a == null && (day < TODAY || etHour(NOW) >= 17)) {
            const sj = await nq(`company/${sym}/earnings-surprise`), tr = sj && sj.data && sj.data.earningsSurpriseTable && sj.data.earningsSurpriseTable.rows;
            const [y, m, dd] = day.split('-'), rep = `${+m}/${+dd}/${y}`;
            const row = Array.isArray(tr) ? tr.find(x => x.dateReported === rep) : null; if (row) { a = money(row.eps); if (it.epsF == null) it.epsF = money(row.consensusForecast); }
          }
          if (a != null) { it.epsA = a; filled++; }
        }
      }
    }
    // réaction de l'action (Yahoo, clôtures quotidiennes)
    for (const it of cal.filter(x => x.kind === 'earn' && x.epsA != null && x.move == null && x.date >= etDate(NOW.getTime() - 10 * 864e5))) {
      const sym = tick(it); if (!sym) continue;
      const yj = await get(`https://query1.finance.yahoo.com/v8/finance/chart/${sym}?range=1mo&interval=1d`, 'json'); const res = yj && yj.chart && yj.chart.result && yj.chart.result[0]; if (!res) continue;
      const ts = res.timestamp || [], cl = (res.indicators.quote[0] || {}).close || [];
      const ds = ts.map(t => etDate(t * 1000)), i = ds.indexOf(it.date); if (i < 0) continue;
      const pre = it.time < '09:30', a = pre ? i : i + 1, b = a - 1;
      if (cl[a] != null && cl[b] != null && a < ds.length && (a < ds.length - 1 || etHour(NOW) >= 16.1 || ds[a] < TODAY)) { it.move = r1((cl[a] / cl[b] - 1) * 100, 1); filled++; }
    }
    // garde 30 jours de résultats
    D.calendar = cal.filter(x => x.kind !== 'earn' || x.date >= etDate(NOW.getTime() - 30 * 864e5));
    if (added || filled) { dataChanged = true; }
    log.push(`résultats d'entreprises : ${added} ajoutés, ${filled} chiffres remplis`);
  }
} catch (e) { log.push('résultats : erreur ' + e.message); }

// ---------- 6. Pourquoi ça bouge et recap du jour (prix + manchettes du fil en direct) ----------
const LV = await get('https://raw.githubusercontent.com/Raphydoc/scorecard/direct/live.json', 'json');
const SYM = {xauusd: 'GC=F', xagusd: 'SI=F', nasdaq: '^NDX', spx500: '^GSPC', us30: '^DJI', rut: '^RUT', usd: 'DX-Y.NYB', usoil: 'CL=F', btcusd: 'BTC-USD', eurusd: 'EURUSD=X', usdjpy: 'JPY=X', usdcad: 'CAD=X',
  gbpusd: 'GBPUSD=X', audusd: 'AUDUSD=X', usdchf: 'CHF=X', nzdusd: 'NZDUSD=X', sox: '^SOX', gdx: 'GDX', eurcad: 'EURCAD=X', eurgbp: 'EURGBP=X', eurjpy: 'EURJPY=X', eurchf: 'EURCHF=X', euraud: 'EURAUD=X', gbpaud: 'GBPAUD=X'};
const NAME = {xauusd: ['l’or', 'gold'], xagusd: ['l’argent', 'silver'], nasdaq: ['le Nasdaq 100', 'the Nasdaq 100'], spx500: ['le S&P 500', 'the S&P 500'], us30: ['le Dow Jones', 'the Dow'], rut: ['le Russell 2000', 'the Russell 2000'],
  usd: ['le dollar (DXY)', 'the dollar (DXY)'], usoil: ['le pétrole WTI', 'WTI oil'], btcusd: ['le bitcoin', 'bitcoin'], eurusd: ['EUR/USD', 'EUR/USD'], usdjpy: ['USD/JPY', 'USD/JPY'], usdcad: ['USD/CAD', 'USD/CAD'],
  gbpusd: ['GBP/USD', 'GBP/USD'], audusd: ['AUD/USD', 'AUD/USD'], usdchf: ['USD/CHF', 'USD/CHF'], nzdusd: ['NZD/USD', 'NZD/USD'], sox: ['le SOX (semi-conducteurs)', 'the SOX (chips)'], gdx: ['le GDX (mines d’or)', 'GDX (gold miners)'],
  eurcad: ['EUR/CAD', 'EUR/CAD'], eurgbp: ['EUR/GBP', 'EUR/GBP'], eurjpy: ['EUR/JPY', 'EUR/JPY'], eurchf: ['EUR/CHF', 'EUR/CHF'], euraud: ['EUR/AUD', 'EUR/AUD'], gbpaud: ['GBP/AUD', 'GBP/AUD']};
const KW = {xauusd: /\bgold\b/i, xagusd: /\bsilver\b/i, usoil: /\boil\b|crude|opec|brent|\bwti\b/i, btcusd: /bitcoin|crypto|\bbtc\b/i, nasdaq: /nasdaq|tech stock|nvidia|apple|microsoft|alphabet|google|meta\b|amazon|tesla/i,
  spx500: /s&p|wall street|stock market|stocks? (rise|fall|rall|slip|drop|gain|climb)/i, us30: /\bdow\b/i, rut: /russell|small.?cap/i, usd: /dollar|\bfed\b|federal reserve|fomc|powell|treasur|yields?\b/i,
  eurusd: /\beuro\b|\becb\b|eurozone|euro zone|lagarde/i, usdjpy: /\byen\b|\bboj\b|bank of japan|japan/i, gbpusd: /sterling|\bpound\b|\bboe\b|bank of england|\buk\b|britain|british/i, usdcad: /canad|loonie|bank of canada/i,
  audusd: /australia|aussie|\brba\b/i, nzdusd: /new zealand|kiwi|rbnz/i, usdchf: /swiss|\bfranc\b|\bsnb\b/i, sox: /chip|semiconductor|nvidia|\bamd\b|broadcom|tsmc|micron|intel/i, gdx: /gold miner|newmont|barrick|miners|\bgold\b/i};
KW.eurcad = new RegExp(KW.eurusd.source + '|' + KW.usdcad.source, 'i'); KW.eurgbp = new RegExp(KW.eurusd.source + '|' + KW.gbpusd.source, 'i'); KW.eurjpy = new RegExp(KW.eurusd.source + '|' + KW.usdjpy.source, 'i');
KW.eurchf = new RegExp(KW.eurusd.source + '|' + KW.usdchf.source, 'i'); KW.euraud = new RegExp(KW.eurusd.source + '|' + KW.audusd.source, 'i'); KW.gbpaud = new RegExp(KW.gbpusd.source + '|' + KW.audusd.source, 'i');
const HI = /\bfed\b|federal reserve|fomc|powell|\bcpi\b|inflation|payroll|jobs report|nonfarm|rate (cut|hike|decision)|\becb\b|\bboj\b|tariff|recession/i;
const hm = t => new Date(t).toLocaleTimeString('fr-CA', {timeZone: 'America/Toronto', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'}).replace(/\s/g, '').replace('h', ' h ');
const pctFR = v => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2).replace('.', ',') + ' %', pctEN = v => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2) + '%';
if (LV && LV.q) {
  const news = (LV.news || []).filter(n => n.t && NOW - n.t < 14 * 36e5 && n.title && n.url);
  const mv = {}; for (const [a, s] of Object.entries(SYM)) { const q = LV.q[s]; if (q && q[1] != null && !isNaN(q[1])) mv[a] = +q[1]; }
  const items = {};
  for (const a of Object.keys(SYM)) {
    if (mv[a] == null) continue;
    const rel = news.filter(n => KW[a].test(n.title)).sort((x, y) => (HI.test(y.title) - HI.test(x.title)) || (y.t - x.t)).slice(0, 2);
    const nm = NAME[a], dir = mv[a] > 0.05 ? ['monte', 'is up'] : mv[a] < -0.05 ? ['recule', 'is down'] : ['est stable', 'is flat'];
    const fr = `${nm[0][0].toUpperCase() + nm[0].slice(1)} ${dir[0]} (${pctFR(mv[a])}). ` + (rel.length ? `Manchettes liées : ${rel.map(n => `« ${n.fr || n.title} » (${hm(n.t)})`).join(' ; ')}.` : 'Aucune manchette liée dans le fil d’aujourd’hui.');
    const en = `${nm[1][0].toUpperCase() + nm[1].slice(1)} ${dir[1]} (${pctEN(mv[a])}). ` + (rel.length ? `Related headlines: ${rel.map(n => `“${n.title}” (${hm(n.t)})`).join('; ')}.` : 'No related headline in today’s feed.');
    items[a] = {move: pctFR(mv[a]), fr, en, src: rel.map(n => [`${n.src} : ${(n.fr || n.title).slice(0, 70)}`, n.url]), auto: true};
  }
  const ranked = Object.keys(mv).filter(a => A16.includes(a) || a === 'sox').sort((x, y) => Math.abs(mv[y]) - Math.abs(mv[x])).slice(0, 4);
  const top = news.filter(n => HI.test(n.title)).slice(0, 2);
  const summary = {fr: `Plus fortes variations du jour : ${ranked.map(a => `${NAME[a][0]} ${pctFR(mv[a])}`).join(', ')}.` + (top.length ? ` À surveiller : ${top.map(n => `« ${n.fr || n.title} »`).join(' ; ')}.` : ''),
    en: `Biggest moves today: ${ranked.map(a => `${NAME[a][1]} ${pctEN(mv[a])}`).join(', ')}.` + (top.length ? ` Watch: ${top.map(n => `“${n.title}”`).join('; ')}.` : ''), src: top.map(n => [n.src, n.url])};
  const lastWhy = (D.why || {}).asOf ? Date.parse(D.why.asOf) : 0;
  if (Object.keys(items).length && NOW - lastWhy > 50 * 6e4) { D.why = {asOf: NOWISO, auto: true, summary, items}; dataChanged = true; log.push(`pourquoi ça bouge : ${Object.keys(items).length} actifs`); }

  // recap du jour : une fois, après la fermeture de New York (16 h 15 à 23 h), en semaine
  const wd = new Date(NOW.toLocaleString('en-US', {timeZone: 'America/Toronto'})).getDay();
  const ts = D.ts = D.ts || {}; ts.recaps = ts.recaps || [];
  if (wd >= 1 && wd <= 5 && igH >= 16.25 && igH < 23 && !ts.recaps.some(r => r.date === TODAY && r.session === 'ny')) {
    const sec = (keys) => keys.filter(a => mv[a] != null);
    const line = (keys, l) => sec(keys).map(a => `${NAME[a][l]} ${l ? pctEN(mv[a]) : pctFR(mv[a])}`).join(', ');
    const S = {indices: ['nasdaq', 'spx500', 'us30', 'rut', 'sox'], metals: ['xauusd', 'xagusd', 'gdx'], forex: ['usd', 'eurusd', 'usdjpy', 'gbpusd', 'usdcad', 'audusd'], crypto: ['btcusd'], energy: ['usoil']};
    const best = ranked[0], hl = news.filter(n => HI.test(n.title)).slice(0, 3).concat(news.slice(0, 3)).filter((n, i, arr) => arr.indexOf(n) === i).slice(0, 3);
    const sections = {}; for (const [k, keys] of Object.entries(S)) { if (sec(keys).length) sections[k] = {fr: line(keys, 0)[0].toUpperCase() + line(keys, 0).slice(1) + '.', en: line(keys, 1)[0].toUpperCase() + line(keys, 1).slice(1) + '.'}; }
    if (best) {
      ts.recaps.unshift({date: TODAY, session: 'ny', auto: true,
        title: `Journée du ${new Date(TODAY + 'T12:00:00').toLocaleDateString('fr-CA', {day: 'numeric', month: 'long'})} : ${NAME[best][0]} ${pctFR(mv[best])}`,
        title_en: `${new Date(TODAY + 'T12:00:00').toLocaleDateString('en-CA', {month: 'long', day: 'numeric'})}: ${NAME[best][1]} ${pctEN(mv[best])}`,
        body: `Bilan automatique de la journée (variations depuis la clôture d’hier). ${summary.fr}` + (hl.length ? ` Grosses manchettes : ${hl.map(n => `« ${n.fr || n.title} » (${n.src})`).join(' ; ')}.` : ''),
        body_en: `Automatic daily summary (changes since yesterday’s close). ${summary.en}` + (hl.length ? ` Top headlines: ${hl.map(n => `“${n.title}” (${n.src})`).join('; ')}.` : ''),
        sections, sources: hl.map(n => n.url)});
      ts.recaps = ts.recaps.slice(0, 40); ts.asOf = NOWISO; dataChanged = true; log.push('recap du jour écrit');
    }
  }
}

// ---------- écriture ----------
if (dataChanged) { D.updatedAt = NOWISO; fs.writeFileSync('data.json', JSON.stringify(D, null, 1)); }
if (intlChanged) { INTL.asOf = NOWISO; fs.writeFileSync('intl.json', JSON.stringify(INTL, null, 1)); }
ST.lastRun = NOWISO; ST.lastLog = log.concat(DBG);
fs.writeFileSync('auto_state.json', JSON.stringify(ST, null, 1));
console.log(log.join('\n') || 'rien de nouveau');
