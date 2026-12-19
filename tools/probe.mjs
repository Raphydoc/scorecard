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
await t('ABS dataflows', 'https://data.api.abs.gov.au/rest/dataflow/ABS', s => [...s.matchAll(/id="([^"]*CPI[^"]*)"/g)].map(x => x[1]).join(' '), {h: {Accept: 'application/xml'}});
await t('NBS links', 'https://www.stats.gov.cn/english/PressRelease/', links('Purchasing', 3));
await t('StatsNZ releases', 'https://www.stats.govt.nz/information-releases/?filters=Consumers%20price%20index', links('price-index|labour-market|gross-domestic', 8));
await t('StatsNZ cpi rel', 'https://www.stats.govt.nz/information-releases/consumers-price-index-september-2026-quarter/', grab('percent', 4));
await t('StatsNZ lab rel', 'https://www.stats.govt.nz/information-releases/labour-market-statistics-september-2026-quarter/', grab('percent', 4));
await t('JP CPI z', 'https://www.stat.go.jp/english/data/cpi/1581-z.html', s => strip(s).slice(600, 2500));
await t('JP CPI links', 'https://www.stat.go.jp/english/data/cpi/index.html', links('15|pdf|xls|csv|Ku-area', 15));
await t('JP LFS links', 'https://www.stat.go.jp/english/data/roudou/index.html', links('result|month|pdf|xls', 15));
await t('ESRI links', 'https://www.esri.cao.go.jp/en/sna/sokuhou/sokuhou_top.html', links('20|qe|pdf|csv', 15));
await t('BFS LIK', 'https://www.bfs.admin.ch/bfs/en/home/statistics/prices/consumer-price-index.html', grab('%|percent', 4));
fs.writeFileSync('probe_out.txt', out.join('\n'));
