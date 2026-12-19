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
await t('ABS CPI_M', 'https://data.api.abs.gov.au/rest/data/ABS,CPI_M/3.10001.10.50.M?startPeriod=2026-08&format=csvfilewithlabels', s => s.slice(0, 900), {h: {Accept: 'text/csv'}});
await t('ABS CPI_M all', 'https://data.api.abs.gov.au/rest/data/ABS,CPI_M/..10001...M?startPeriod=2026-10&format=csvfilewithlabels', s => s.split('\n').slice(0, 12).join('\n'), {h: {Accept: 'text/csv'}});
await t('NBS PMI', 'https://www.stats.gov.cn/english/PressRelease/202612/t20261201_1965979.html', grab('percent', 3));
await t('JP CPI ja', 'https://www.stat.go.jp/data/cpi/sokuhou/tsuki/index-z.html', grab('生鮮食品を除く', 3));
await t('JP CPI ku', 'https://www.stat.go.jp/data/cpi/sokuhou/tsuki/index-k.html', grab('生鮮食品を除く', 3));
await t('JP LFS ja', 'https://www.stat.go.jp/data/roudou/sokuhou/tsuki/index.html', grab('完全失業率', 3));
await t('ESRI ts', 'https://www.esri.cao.go.jp/en/sna/data/sokuhou/files/2026/qe263_2/gdemenuea.html', links('csv|xls', 20));
await t('StatsNZ raw', 'https://www.stats.govt.nz/information-releases/consumers-price-index-september-2026-quarter/', raw('percent', 3));
await t('RBNZ m1', 'https://www.rbnz.govt.nz/-/media/project/sites/rbnz/files/statistics/series/m/m1/hm1.xlsx', s => 'len ' + s.length + ' ' + s.slice(0, 80));
await t('BFS de', 'https://www.bfs.admin.ch/bfs/de/home/statistiken/preise/landesindex-konsumentenpreise.html', grab('Prozent|%', 4));
fs.writeFileSync('probe_out.txt', out.join('\n'));
