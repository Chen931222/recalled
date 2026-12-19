// Measures the matcher on queries a seller would type, built from real notices, plus negatives.
// Positives (model): brand short name + product name + a listed model, typed loosely (lower case; hyphens dropped).
// Positives (no model): brand + product name, for notices that list no models.
// Negatives: same brand + product but a model the notice does not list (must not be "likely" for that notice);
//            brands that are not in the index at all (must be "none").
// Every eligible notice is queried, not a sample. Until 2026-12-19 this drew 50 + 25 + 25 notices with a
// seeded shuffle of the whole list, so one new notice swapped the entire sample: the daily update failed
// for 15 days on two notices the matcher had never ranked, while its real hit rate had not moved.
import { readFileSync, writeFileSync } from 'node:fs';
import { prepare, check, normBrand, normModel } from '../site/js/match.js';

const recs = JSON.parse(readFileSync(new URL('../site/data/recalls.json', import.meta.url), 'utf8'));
const P = prepare(recs);
const short = (b) => normBrand(b).split(' ').slice(0, 2).join(' ');

const named = recs.filter((r) => r.source === 'CPSC' && r.brands.length && r.products.length);
const withModel = named.filter((r) => r.models.length);
const noModel = named.filter((r) => !r.models.length);
const rows = [];

for (const r of withModel) {
  for (const m of r.models) {
    for (const typed of new Set([m.toLowerCase(), m.replace(/-/g, '')])) {
      const q = `${short(r.brands[0])} ${r.products[0]} ${typed}`;
      const top = check(P, q).matches[0];
      // Another notice that lists the same model is also a correct "likely" (expanded or repeated recalls).
      const right = top?.record.id === r.id || (top?.record.models || []).some((x) => normModel(x) === normModel(m));
      rows.push({ kind: 'pos-model', id: r.id, q, ok: top?.level === 'likely' && right, got: top ? `${top.level} ${top.record.id}` : 'none' });
    }
  }
}
for (const r of noModel) {
  const q = `${short(r.brands[0])} ${r.products[0]}`;
  const res = check(P, q);
  const hit = res.matches.findIndex((x) => x.record.id === r.id);
  rows.push({ kind: 'pos-nomodel', id: r.id, q, ok: hit >= 0 && hit < 3, got: hit >= 0 ? `rank ${hit + 1} ${res.matches[hit].level}` : 'not in top 5' });
}
// Skips notices whose product name itself contains a listed model: there the query does name a recalled model.
for (const r of withModel.filter((x) => !x.models.some((m) => normModel(x.products[0]).includes(normModel(m))))) {
  const q = `${short(r.brands[0])} ${r.products[0]} ZQ7351X`;
  const res = check(P, q);
  const bad = res.matches.find((x) => x.record.id === r.id && x.level === 'likely');
  rows.push({ kind: 'neg-model', id: r.id, q, ok: !bad, got: res.level });
}
const fake = ['Lumora', 'Pebblenest', 'Tavikko', 'Brindlewood Baby', 'Quillon', 'Mossberry', 'Zephyrine', 'Oakhollow', 'Kestrelle', 'Vantoria', 'Glimmerleaf', 'Corvalis', 'Wrenfield', 'Halvora', 'Sundrift', 'Pinewhistle', 'Marlowe Kids', 'Tessaline', 'Brightfern', 'Calloway Tots', 'Nimbleroot', 'Ashgrove', 'Ellowyn', 'Faircliff', 'Juniper Lane'];
const things = ['stroller', 'crib', 'high chair', 'play yard', 'baby carrier'];
fake.forEach((b, i) => {
  const q = `${b} ${things[i % things.length]} ${['A100', 'TX-22', 'M5', 'K900', 'S-3'][i % 5]}`;
  const res = check(P, { brand: b, product: things[i % things.length], model: ['A100', 'TX-22', 'M5', 'K900', 'S-3'][i % 5] });
  rows.push({ kind: 'neg-brand', id: '-', q, ok: res.level === 'none', got: res.level + (res.matches[0] ? ' ' + res.matches[0].record.id : '') });
});

// Big recalls: every notice whose units line says 1 million or more, chosen by that rule
// alone, not by hand. Query = the shortest brand on the notice + the first five words of
// its product name. Right if that notice is in the top 5. Added 2026-11-23 after spot
// checks found the Rock 'n Play and Boppy lounger notices missing from the index.
const unitsOf = (s) => {
  const m = /([\d.,]+)\s*million/i.exec(s || '');
  if (m) return parseFloat(m[1].replace(/,/g, '')) * 1e6;
  const n = /\b(\d{1,3}(?:,\d{3})+|\d{4,})\b/.exec(s || '');
  return n ? parseFloat(n[1].replace(/,/g, '')) : 0;
};
for (const r of recs.filter((x) => unitsOf(x.units) >= 1e6 && x.brands.length && x.products.length)) {
  const brand = [...r.brands].sort((a, b) => a.length - b.length)[0].split(/,\s*of\b/i)[0];
  const bw = new Set(normBrand(brand).split(' '));
  const product = r.products[0].replace(/^all models of\s+/i, '').split(/\s+/).filter((w) => !bw.has(w.toLowerCase().replace(/[^a-z0-9]/g, ''))).slice(0, 5).join(' ');
  const res = check(P, { brand, product });
  const hit = res.matches.findIndex((x) => x.record.id === r.id);
  rows.push({ kind: 'big', id: r.id, q: `${brand} | ${product}`, ok: hit >= 0, got: hit >= 0 ? `rank ${hit + 1} ${res.matches[hit].level}` : `${res.level}, not in top 5` });
}

const by = {};
for (const r of rows) { by[r.kind] ||= [0, 0]; by[r.kind][1]++; if (r.ok) by[r.kind][0]++; }
const pct = ([ok, n]) => `${((100 * ok) / n).toFixed(1)}%`;
console.log(Object.entries(by).map(([k, v]) => `${k.padEnd(12)} ${v[0]}/${v[1]}  ${pct(v)}`).join('\n'));
const fails = rows.filter((r) => !r.ok);
console.log(`\nfailures (${fails.length}), up to 10 per set:`);
for (const k of Object.keys(by)) for (const f of fails.filter((x) => x.kind === k).slice(0, 10)) console.log(`- [${k}] ${f.q}  →  ${f.got}  (want ${f.id})`);
writeFileSync(new URL('./eval-result.json', import.meta.url), JSON.stringify({ by, failures: fails.map(({ ok, ...f }) => f) }, null, 1));

// Fail the run (and the daily data update) if a set's hit rate drops clearly below what it scored on
// 2026-12-19 (99.1%, 93.2%, 99.8%, 100%, 98.4%). Rates, so new notices alone do not trip it. "big" also
// keeps its count, because a rate alone would not notice notices going missing from the index.
const FLOOR = { 'pos-model': 0.985, 'pos-nomodel': 0.92, 'neg-model': 0.99, 'neg-brand': 1, big: 0.95 };
const FLOOR_COUNT = { big: 60 };
for (const [k, min] of Object.entries(FLOOR)) {
  const [ok, n] = by[k] ?? [0, 0];
  if (!n || ok / n < min) { console.error(`${k}: ${ok}/${n} is below ${min * 100}%`); process.exitCode = 1; }
  if (ok < (FLOOR_COUNT[k] ?? 0)) { console.error(`${k}: ${ok} hits, expected at least ${FLOOR_COUNT[k]}`); process.exitCode = 1; }
}
