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
await t('ABS dataflows', 'https://data.api.abs.gov.au/rest/dataflow/ABS', s => (s.match(/id="(CPI[^"]*|LF[^"]*)"[^>]*>[\s\S]{0,300}?<com:Name xml:lang="en">([^<]*)/g) || []).map(x => x.replace(/[\s\S]*id="([^"]*)"[\s\S]*<com:Name xml:lang="en">/, '$1 : ')).join('\n') || s.slice(0, 300), {h: {Accept: 'application/xml'}});
await t('ABS LF ur', 'https://data.api.abs.gov.au/rest/data/ABS,LF/M13.3.1599.20.AUS.M?startPeriod=2026-06&format=csvfilewithlabels', s => s.slice(0, 1500), {h: {Accept: 'text/csv'}});
await t('ABS LF emp', 'https://data.api.abs.gov.au/rest/data/ABS,LF/M3.3.1599.20.AUS.M?startPeriod=2026-06&format=csvfilewithlabels', s => s.slice(0, 1500), {h: {Accept: 'text/csv'}});
await t('SNB plkopr', 'https://data.snb.ch/api/cube/plkopr/data/csv/en?fromDate=2026-06', s => s.slice(0, 1500));
await t('NBS en', 'https://www.stats.gov.cn/english/PressRelease/', grab('Purchasing Managers', 5));
await t('StatsNZ CPI', 'https://www.stats.govt.nz/indicators/consumers-price-index-cpi/', grab('percent', 4));
await t('StatsNZ emp', 'https://www.stats.govt.nz/indicators/employment-rate/', grab('percent', 4));
await t('StatsNZ unemp', 'https://www.stats.govt.nz/indicators/unemployment-rate/', grab('percent', 4));
await t('StatsNZ GDP', 'https://www.stats.govt.nz/indicators/gross-domestic-product-gdp/', grab('percent', 4));
await t('JP CPI', 'https://www.stat.go.jp/english/data/cpi/1581-z.html', grab('fresh food', 4));
await t('JP CPI tokyo', 'https://www.stat.go.jp/english/data/cpi/1581-t.html', grab('fresh food', 4));
await t('JP LFS', 'https://www.stat.go.jp/english/data/roudou/results/month/index.html', grab('unemployment rate', 4));
await t('JP stat cpi index', 'https://www.stat.go.jp/english/data/cpi/index.html', grab('Latest|Summary', 6));
await t('ESRI GDP', 'https://www.esri.cao.go.jp/en/sna/sokuhou/sokuhou_top.html', grab('real GDP|growth rate', 4));
await t('ONS mGDP', 'https://www.ons.gov.uk/generator?format=csv&uri=/economy/grossdomesticproductgdp/timeseries/ecy2/mgdp', s => s.slice(-400));
await t('ONS mGDP mom', 'https://www.ons.gov.uk/generator?format=csv&uri=/economy/grossdomesticproductgdp/timeseries/ecyx/mgdp', s => s.slice(-400));
fs.writeFileSync('probe_out.txt', out.join('\n'));
