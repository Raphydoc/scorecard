// Bloc « Marché » du score de l'or, commun au Scorecard (index.html) et au Gold Terminal (gold/index.html).
// Il lit gold.json (mis à jour par .github/workflows/gold.yml) et donne un score de −100 à +100
// à partir de 5 forces de marché sur 20 séances. Le COT et la tendance n'y sont pas : ils sont déjà
// comptés dans les blocs Sentiment et Technique du Scorecard.
// Score commun de l'or = Macro (40) + Technique (25) + Sentiment (15) + Marché (20).
(function () {
  var lastIdx = function (a) { for (var i = a.length - 1; i >= 0; i--) if (a[i] != null) return i; return -1; };
  var valAt = function (a, i) { for (var j = i; j >= 0; j--) if (a[j] != null) return a[j]; return null; };
  var cl = function (v) { return Math.max(-1, Math.min(1, v)); };
  function chg(a, n, rate) {
    if (!a) return null; var i = lastIdx(a); if (i < 0 || i - n < 0) return null;
    var v = a[i], p = valAt(a, i - n); if (p == null) return null;
    return rate ? v - p : (v / p - 1) * 100;
  }
  function compute(g, h) {
    h = h || 20; if (!g || !g.s || !g.s.gold) return null; var s = g.s;
    var mg = s.gdx ? s.gold.map(function (v, i) { return v != null && s.gdx[i] != null ? s.gdx[i] / v : null; }) : null;
    var P = [
      {k: 'ry', n: 'Taux réel 10 ans', raw: chg(s.ry10, h, 1), f: function (x) { return cl(-x / 0.25); }, u: ' pt', up: 'en hausse', dn: 'en baisse'},
      {k: 'usd', n: 'Dollar (DXY)', raw: chg(s.dxy, h, 0), f: function (x) { return cl(-x / 2); }, u: ' %', up: 'en hausse', dn: 'en baisse'},
      {k: 'fed', n: 'Taux 2 ans (Fed)', raw: chg(s.y2, h, 1), f: function (x) { return cl(-x / 0.3); }, u: ' pt', up: 'en hausse', dn: 'en baisse'},
      {k: 'mines', n: 'Mines contre or', raw: chg(mg, h, 0), f: function (x) { return cl(x / 5); }, u: ' %', up: 'plus fortes que l\u2019or', dn: 'plus faibles que l\u2019or'},
      {k: 'peur', n: 'Peur (VIX)', raw: chg(s.vix, h, 1), f: function (x) { return cl(-x / 5); }, u: ' pt', up: 'en hausse', dn: 'en baisse'}
    ];
    P.forEach(function (p) { p.v = p.raw == null ? 0 : p.f(p.raw); p.pts = W.mkt * p.v / P.length; });
    var score = Math.round(P.reduce(function (a, p) { return a + p.v; }, 0) / P.length * 100);
    return {score: score, pts: Math.round(W.mkt * score / 100), parts: P, date: g.dates[g.dates.length - 1], h: h};
  }
  var W = {macro: 40, tech: 25, sent: 15, mkt: 20};
  window.GoldForces = {compute: compute, W: W};
})();
