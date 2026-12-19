// sonde temporaire : teste des sources et écrit probe_out.txt
import fs from 'node:fs';
const H = {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', 'Accept': '*/*'};
const out = [];
async function t(name, url, f, opt = {}) {
  try { const r = await fetch(url, {headers: {...H, ...(opt.h || {})}, signal: AbortSignal.timeout(25000)}); const s = await r.text();
    out.push(`### ${name} [${r.status}] ${url}\n${(f ? f(s) : s.slice(0, 600))}\n`); }
  catch (e) { out.push(`### ${name} ERR ${e.message} ${url}\n`); }
}
const strip = s => s.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
const grab = (re, n = 6) => s => { const t = strip(s), m = []; let x; const R = new RegExp(re, 'gi'); while ((x = R.exec(t)) && m.length < n) m.push(t.slice(Math.max(0, x.index - 150), x.index + 250)); return m.join('\n---\n') || t.slice(0, 400); };
const links = (re, n = 15) => s => { const m = [...s.matchAll(/<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)].map(x => x[1] + ' | ' + strip(x[2]).trim()).filter(x => new RegExp(re, 'i').test(x)); return m.slice(0, n).join('\n') || 'aucun lien'; };
const raw = (re, n = 4, w = 300) => s => { const m = []; let x; const R = new RegExp(re, 'g'); while ((x = R.exec(s)) && m.length < n) m.push(s.slice(Math.max(0, x.index - w), x.index + w).replace(/\s+/g, ' ')); return `len ${s.length}\n` + (m.join('\n---\n') || 'rien'); };
async function tj(name, url, f) { try { const r = await fetch(url, {headers: H, signal: AbortSignal.timeout(25000)}); const s = new TextDecoder('shift_jis').decode(await r.arrayBuffer()); out.push(`### ${name} [${r.status}] ${url}\n${f(s)}\n`); } catch (e) { out.push(`### ${name} ERR ${e.message}\n`); } }
await t('ABS CPI_M dsd', 'https://data.api.abs.gov.au/rest/dataflow/ABS/CPI_M/latest?references=datastructure', s => [...s.matchAll(/<structure:Dimension id="([^"]+)"[^>]*position="(\d+)"/g)].map(x => x[2] + ':' + x[1]).join(' ') + ' | ' + (s.match(/<structure:Dataflow [^>]*>/) || [''])[0], {h: {Accept: 'application/xml'}});
await t('ABS CPI_M 2', 'https://data.api.abs.gov.au/rest/data/ABS,CPI_M,1.0.0/all?lastNObservations=1&format=csvfilewithlabels', s => s.split('\n').slice(0, 3).join('\n') + '\n' + s.split('\n').filter(l => /All groups CPI/.test(l)).slice(0, 10).join('\n'), {h: {Accept: 'text/csv'}});
await t('ABS page', 'https://www.abs.gov.au/statistics/economy/price-indexes-and-inflation/consumer-price-index-australia/latest-release', grab('twelve months|annual', 3));
await t('ABS lf page', 'https://www.abs.gov.au/statistics/labour/employment-and-unemployment/labour-force-australia/latest-release', grab('unemployment rate', 2));
await t('NZ lab emp', 'https://www.stats.govt.nz/information-releases/labour-market-statistics-september-2026-quarter/', raw('[Ee]mployment (rose|fell|increased|decreased|was)', 3, 200));
for (const k of ['index-t', 'index-ku', 'index-kubu', 'index-k2']) await tj('JP ' + k, `https://www.stat.go.jp/data/cpi/sokuhou/tsuki/${k}.html`, s => grab('生鮮食品を除く', 1)(s).slice(0, 400));
await tj('JP cpi top', 'https://www.stat.go.jp/data/cpi/index.html', links('sokuhou|区部', 12));
fs.writeFileSync('probe_out.txt', out.join('\n'));
