import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  targetYear, parseRobots, robotsAllows, decodeHtml, findLinks, hasAnyHarmonogram, fragmentUrls, normalize,
  parseHarmonogram, validate, entriesFromParsed, applyEntries, sameDates, hasYear, serialize, decide,
} from './sprawdz.mjs';

const fx = (y) => fs.readFileSync(new URL(`./test/fixtures/harmonogram-${y}.txt`, import.meta.url), 'utf8');
// stałe dane testowe (nie czytamy żywego terminy.json, bo automat go zmienia)
const CURRENT = {
  updated: '2026-12-21',
  checked: '2026-12-21',
  source: 'https://egzaminy.gov.pl/pliki/4656/99d14cc9',
  e8: [{ year: 2027, start: '2027-05-10T09:00:00+02:00', label: 'Egzamin ósmoklasisty 2027', first: 'język polski' }],
  matura: [{ year: 2027, start: '2027-05-04T09:00:00+02:00', label: 'Matura 2027', first: 'język polski (poziom podstawowy)' }],
};

test('rok docelowy: po 1 czerwca następny rok', () => {
  assert.equal(targetYear('2026-05-31'), 2026);
  assert.equal(targetYear('2026-06-01'), 2027);
  assert.equal(targetYear('2026-08-21'), 2027);
  assert.equal(targetYear('2026-12-21'), 2027);
  assert.equal(targetYear('2027-02-05'), 2027);
});

test('robots.txt: cke.gov.pl blokuje ogólne boty, egzaminy.gov.pl pozwala', () => {
  const cke = parseRobots('User-agent: Scrapy\nAllow: /\n\nUser-agent: *\nDisallow: /\n');
  assert.equal(robotsAllows(cke, '/egzamin-osmoklasisty/'), false);
  const ez = parseRobots('User-agent: *\nAllow: /\n\nDisallow: /debug/\nDisallow: /api/internal/\n');
  assert.equal(robotsAllows(ez, '/egzamin-osmoklasisty/harmonogram'), true);
  assert.equal(robotsAllows(ez, '/cke/fragmenty/publikacje?x=1'), true);
  assert.equal(robotsAllows(ez, '/debug/x'), false);
  assert.equal(robotsAllows(parseRobots(''), '/cokolwiek'), true);
});

test('robots.txt: grupa własna, najdłuższa reguła i znak $', () => {
  const g = parseRobots('User-agent: MaturaProstoTerminy\nDisallow: /a/\nAllow: /a/b\n\nUser-agent: *\nDisallow: /\n');
  assert.equal(robotsAllows(g, '/a/x'), false);
  assert.equal(robotsAllows(g, '/a/b'), true);
  assert.equal(robotsAllows(g, '/inne'), true);
  const g2 = parseRobots('User-agent: *\nDisallow: /*.pdf$\n');
  assert.equal(robotsAllows(g2, '/x/plik.pdf'), false);
  assert.equal(robotsAllows(g2, '/x/plik.pdf?v=1'), true);
});

const FRAG = `
<a class="document-files__file" href="https://egzaminy.gov.pl/pliki/4656/abc" aria-label="Otwórz: x" type="application/pdf">
  <span class="document-files__file-name" data-document-file-name="Komunikat o harmonogramie egzaminów w 2027 r.">Komunikat o&nbsp;harmonogramie egzaminów w&nbsp;2027 r.</span></a>
<a class="document-files__file" href="https://egzaminy.gov.pl/pliki/4657/def"><span data-document-file-name="Komunikat o dostosowaniach egzaminu ósmoklasisty w 2027 r.">Komunikat o&nbsp;dostosowaniach egzaminu ósmoklasisty w&nbsp;2027 r.</span></a>`;

test('szukanie linku po tekście (egzaminy.gov.pl, z &nbsp;)', () => {
  const l = findLinks(FRAG, 2027, 'https://egzaminy.gov.pl/x');
  assert.equal(l.length, 1);
  assert.equal(l[0].url, 'https://egzaminy.gov.pl/pliki/4656/abc');
  assert.deepEqual(findLinks(FRAG, 2028, 'https://egzaminy.gov.pl/x'), []);
  assert.equal(hasAnyHarmonogram(FRAG, 'https://egzaminy.gov.pl/x'), true);
  assert.equal(hasAnyHarmonogram('<a href="/a">Coś innego</a>', 'https://egzaminy.gov.pl/x'), false);
});

test('szukanie linku po nazwie pliku (cke.gov.pl, http → https, spacje)', () => {
  const html = '<a href="http://cke.gov.pl/images/_KOMUNIKATY/20220819%20E8_EM%202023%20Komunikat%20o%20harmonogramie.pdf">Pobierz</a><a href="/images/inny-2023.pdf">x</a>';
  const l = findLinks(html, 2023, 'https://cke.gov.pl/strona/');
  assert.equal(l.length, 1);
  assert.match(l[0].url, /^https:\/\/cke\.gov\.pl\/images\/_KOMUNIKATY\/20220819/);
});

test('adresy fragmentów z podpisem', () => {
  const html = '<div data-document-group-url="/cke/fragmenty/publikacje?a=1&amp;b=2&amp;signature=zz"></div>';
  assert.deepEqual(fragmentUrls(html, 'https://egzaminy.gov.pl/egzamin-osmoklasisty/harmonogram'), ['https://egzaminy.gov.pl/cke/fragmenty/publikacje?a=1&b=2&signature=zz']);
  assert.equal(decodeHtml('Komunikat o&nbsp;harmonogramie &amp; <b>x</b>'), 'Komunikat o harmonogramie & x');
});

test('normalizacja poszarpanego tekstu pdfjs', () => {
  assert.equal(normalize('z 20 s ierpnia 202 6 r. w 202 7 roku'), 'z 20 sierpnia 2026 r. w 2027 roku');
  assert.equal(normalize('1 0 maja 2027'), '10 maja 2027');
});

test('parser: komunikat na 2027', () => {
  const p = parseHarmonogram(fx(2027), 2027);
  assert.deepEqual(p.warnings, []);
  assert.equal(p.published, '2026-08-20');
  assert.equal(p.headerYear, 2027);
  assert.deepEqual(p.e8.main, { polish: '2027-05-10', maths: '2027-05-11', foreign: '2027-05-12', hours: ['9:00', '9:00', '9:00'] });
  assert.deepEqual(p.matura, { polishPP: '2027-05-04', mathsPP: '2027-05-05', englishPP: '2027-05-06', hourPolish: '9:00' });
  assert.deepEqual(validate(p, 2027), []);
});

test('parser: komunikat na 2026', () => {
  const p = parseHarmonogram(fx(2026), 2026);
  assert.deepEqual(p.warnings, []);
  assert.equal(p.published, '2025-08-20');
  assert.equal(p.e8.main.polish, '2026-05-11');
  assert.equal(p.matura.polishPP, '2026-05-04');
  assert.deepEqual(validate(p, 2026), []);
});

test('walidacja: zły rok, uszkodzony tekst, zła godzina', () => {
  // komunikat na 2026 zinterpretowany jako 2027
  assert.ok(validate(parseHarmonogram(fx(2026), 2027), 2027).length > 0);
  // dzień tygodnia nie pasuje do daty (np. po błędnej normalizacji liczby)
  const brokenDay = fx(2027).replace('1 0 maja 202 7 r. (poniedziałek)', '1 0 maja 202 7 r. (wtorek)');
  assert.notEqual(brokenDay, fx(2027));
  assert.ok(parseHarmonogram(brokenDay, 2027).warnings.some((w) => /dzień tygodnia/.test(w)));
  // zmieniony nagłówek sekcji E8 = brak terminu głównego
  const noE8 = fx(2027).replace(/H ARMONOGRAM EGZAMINU ÓSMOKLASISTY/g, 'COŚ INNEGO');
  assert.ok(validate(parseHarmonogram(noE8, 2027), 2027).some((p) => /E8/.test(p)));
  // pusty tekst
  assert.ok(validate(parseHarmonogram('', 2027), 2027).length >= 3);
  // godzina inna niż 9:00
  const late = parseHarmonogram(fx(2027), 2027);
  late.e8.main.hours = ['9:00', '10:00', '9:00'];
  assert.ok(validate(late, 2027).some((p) => /godzina/.test(p)));
  // data poza majem
  const june = parseHarmonogram(fx(2027), 2027);
  june.e8.main.polish = '2027-06-07';
  assert.ok(validate(june, 2027).some((p) => /nie jest w maju/.test(p)));
});

const parsed2027 = () => parseHarmonogram(fx(2027), 2027);

test('wpisy do terminy.json zgodne z formatem aplikacji i z danymi startowymi', () => {
  const e = entriesFromParsed(parsed2027(), 2027);
  assert.deepEqual(e.e8, CURRENT.e8[0]);
  assert.deepEqual(e.matura, CURRENT.matura[0]);
  assert.equal(sameDates(CURRENT, 2027, e), true);
  assert.equal(hasYear(CURRENT, 2027), true);
  assert.equal(hasYear(CURRENT, 2028), false);
});

test('decide (1): poprawny i inny → aktualizacja, inne lata zostają', () => {
  const p = parsed2027();
  p.e8.main.polish = '2027-05-17'; // udawana zmiana
  const out = decide({ today: '2027-02-05', current: CURRENT, year: 2027, found: { status: 'ok', url: 'https://x/pdf', parsed: p, problems: [] } });
  assert.equal(out.changed, true);
  assert.equal(out.problem, null);
  assert.equal(out.data.e8.find((e) => e.year === 2027).start, '2027-05-17T09:00:00+02:00');
  assert.equal(out.data.checked, '2027-02-05');
  assert.equal(out.data.source, 'https://x/pdf');
  // dodanie nowego roku nie kasuje starego
  const next = applyEntries({ ...CURRENT }, 2028, entriesFromParsed(parseHarmonogram(fx(2026), 2026), 2028), { today: '2027-08-21', source: 's' });
  assert.deepEqual(next.e8.map((e) => e.year), [2027, 2028]);
});

test('decide (2): poprawny i taki sam → tylko checked', () => {
  const out = decide({ today: '2027-01-01', current: CURRENT, year: 2027, found: { status: 'ok', url: 'u', parsed: parsed2027(), problems: [] } });
  assert.equal(out.changed, undefined);
  assert.equal(out.problem, null);
  assert.deepEqual({ ...out.data, checked: CURRENT.checked }, CURRENT);
  assert.equal(out.data.checked, '2027-01-01');
});

test('decide (3): jeszcze nie opublikowano → tylko checked; po 1 września bez danych → Issue', () => {
  const early = decide({ today: '2027-08-08', current: CURRENT, year: 2028, found: { status: 'brak' } });
  assert.equal(early.problem, null);
  assert.equal(early.data.e8.length, 1);
  assert.equal(early.data.checked, '2027-08-08');
  const sep = decide({ today: '2027-09-01', current: CURRENT, year: 2028, found: { status: 'brak' } });
  assert.equal(sep.problem.title, 'CKE nie opublikowało jeszcze harmonogramu na 2028');
  // dane na ten rok już są → bez Issue
  assert.equal(decide({ today: '2026-09-01', current: CURRENT, year: 2027, found: { status: 'brak' } }).problem, null);
});

test('decide (4): podejrzane wyniki nie ruszają dat i dają Issue', () => {
  const bad = decide({ today: '2027-08-21', current: CURRENT, year: 2028, found: { status: 'ok', url: 'u', parsed: null, problems: ['E8: brak terminu głównego'] } });
  assert.ok(bad.problem);
  assert.deepEqual(bad.data.e8, CURRENT.e8);
  const prob = decide({ today: '2027-08-21', current: CURRENT, year: 2028, found: { status: 'problem', details: ['robots.txt blokuje'] } });
  assert.match(prob.problem.title, /wymaga sprawdzenia \(2028\)/);
  assert.match(prob.problem.body, /robots\.txt blokuje/);
  assert.deepEqual(prob.data.matura, CURRENT.matura);
});

test('serialize: stabilny, jeden wpis w linii, czytelny dla aplikacji', () => {
  const s = serialize(CURRENT);
  assert.deepEqual(JSON.parse(s), CURRENT);
  assert.equal(serialize(JSON.parse(s)), s);
  assert.match(s, /\n    \{ "year": 2027, "start": "2027-05-10T09:00:00\+02:00"/);
  assert.match(serialize({ e8: [], matura: [] }), /"e8": \[\]/);
});
