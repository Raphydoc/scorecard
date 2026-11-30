// Calendrier ForexFactory (flux public officiel nfs.faireconomy.media) → ff.json
import fs from 'node:fs';
const out = process.argv[2] || 'ff.json';
const urls = ['https://nfs.faireconomy.media/ff_calendar_thisweek.json', 'https://nfs.faireconomy.media/ff_calendar_nextweek.json'];
const items = []; const got = [];
for (const u of urls) {
  try {
    const r = await fetch(u, {headers: {'User-Agent': 'Mozilla/5.0 scorecard'}});
    if (!r.ok) { console.log(u, r.status); continue; }
    const j = await r.json(); if (!Array.isArray(j)) continue;
    got.push(u.split('_').pop()); j.forEach(x => items.push(x));
  } catch (e) { console.log(u, e.message); }
}
if (!items.length) { console.log('rien reçu'); process.exit(0); }
// garde les anciennes valeurs réelles déjà vues (le flux ne les garde pas toujours)
let old = {}; try { (JSON.parse(fs.readFileSync(out, 'utf8')).items || []).forEach(x => { old[x.country + '|' + x.title + '|' + x.date] = x; }); } catch (e) {}
const seen = new Set(), res = [];
items.forEach(x => { const k = x.country + '|' + x.title + '|' + x.date; if (seen.has(k)) return; seen.add(k);
  const o = old[k]; if (o && o.actual && !x.actual) x.actual = o.actual; res.push(x); });
res.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
fs.writeFileSync(out, JSON.stringify({asOf: new Date().toISOString(), src: 'ForexFactory', weeks: got, items: res}, null, 0));
console.log(res.length, 'événements', got.join(','));
