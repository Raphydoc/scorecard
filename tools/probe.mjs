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
const {createRequire} = await import('node:module'); const require = createRequire(import.meta.url);
try { const pdf = require('pdf-parse/lib/pdf-parse.js'); const b = Buffer.from(await (await fetch('https://www.stat.go.jp/data/cpi/sokuhou/tsuki/pdf/kubu.pdf', {headers: H})).arrayBuffer());
  const d = await pdf(b, {max: 2}); const x = d.text.replace(/\s+/g, ' '); const i = x.indexOf('生鮮食品を除く'); out.push('### PDF tokyo len ' + x.length + '\n' + x.slice(0, 300) + '\n...\n' + x.slice(Math.max(0, i - 200), i + 400)); } catch (e) { out.push('### PDF ERR ' + e.message); }
try { const XLSX = require('xlsx'); const pg = await (await fetch('https://www.stats.govt.nz/information-releases/labour-market-statistics-september-2026-quarter/', {headers: H})).text();
  const u = (pg.replace(/\\\//g, '/').match(/[^"&;]*household-labour-force-survey-[a-z]+-\d{4}-quarter\.xlsx/) || [])[0]; out.push('### NZ url ' + u);
  const b = Buffer.from(await (await fetch(new URL(u, 'https://www.stats.govt.nz/'), {headers: H})).arrayBuffer()); const wb = XLSX.read(b);
  out.push('feuilles : ' + wb.SheetNames.join(' | '));
  for (const n of wb.SheetNames.slice(0, 4)) { const rows = XLSX.utils.sheet_to_json(wb.Sheets[n], {header: 1}); out.push('--- ' + n + '\n' + rows.slice(0, 40).map(r => r.slice(0, 9).join(' ; ')).join('\n')); }
} catch (e) { out.push('### NZ ERR ' + e.message); }
fs.writeFileSync('probe_out.txt', out.join('\n'));
