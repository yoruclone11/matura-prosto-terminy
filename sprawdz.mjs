// Automatyczne sprawdzanie harmonogramu egzaminów CKE (bez AI – same regexy) dla aplikacji Matura Prosto!
// Uruchomienie: node sprawdz.mjs [--dry]   (--dry: nic nie zapisuje, tylko pisze wynik na ekran)
// Zmienne: SPRAWDZ_DZIEN=RRRR-MM-DD (udawana data dzisiejsza), SPRAWDZ_ROK=RRRR (wymuszony rok docelowy).
// Wynik: terminy.json (daty), a przy problemie plik problem.md (pierwsza linia = tytuł Issue, reszta = treść).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const TERMINY_FILE = path.join(HERE, 'terminy.json');
export const PROBLEM_FILE = path.join(HERE, 'problem.md');

export const PRODUCT = 'MaturaProstoTerminy';
export const UA = `${PRODUCT}/1.0 (+https://github.com/yoruclone11/matura-prosto-terminy)`;
const TIMEOUT_MS = 20_000;
const MAX_PDF_BYTES = 15 * 1024 * 1024;
const MAX_CANDIDATES = 3;
const MAX_FRAGMENTS = 4;

const EZ = 'https://egzaminy.gov.pl';
const CKE = 'https://cke.gov.pl';
/** Strony, na których CKE publikuje komunikat (ten sam PDF dla E8 i matury). Główne źródło: egzaminy.gov.pl. */
export const pagesEgzaminy = () => [`${EZ}/egzamin-osmoklasisty/harmonogram`, `${EZ}/egzamin-maturalny/formula-2023/harmonogram`];
export const pagesCke = (y) => [
  `${CKE}/egzamin-osmoklasisty/harmonogram-komunikaty-i-informacje/`,
  `${CKE}/egzamin-maturalny/egzamin-maturalny-w-formule-2023/harmonogram-komunikaty-i-informacje/rok-szkolny-${y - 1}-${y}/`,
];

const MONTHS = ['stycznia', 'lutego', 'marca', 'kwietnia', 'maja', 'czerwca', 'lipca', 'sierpnia', 'września', 'października', 'listopada', 'grudnia'];
const MONTH_NOM = ['styczeń', 'luty', 'marzec', 'kwiecień', 'maj', 'czerwiec', 'lipiec', 'sierpień', 'wrzesień', 'październik', 'listopad', 'grudzień'];
const WD = ['niedziela', 'poniedziałek', 'wtorek', 'środa', 'czwartek', 'piątek', 'sobota'];
const iso = (y, m, d) => `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

// ======================================================================================
// Rok docelowy
// ======================================================================================
/** Po 1 czerwca roku Y celem jest Y+1 (harmonogram ogłaszany do 20 sierpnia), wcześniej – bieżący rok. Ten rok sprawdzamy za każdym razem (aktualizacje). */
export function targetYear(today) {
  const [y, m] = String(today).split('-').map(Number);
  return m >= 6 ? y + 1 : y;
}

// ======================================================================================
// robots.txt
// ======================================================================================
export function parseRobots(txt) {
  const groups = [];
  let cur = null;
  let lastWasAgent = false;
  for (const raw of String(txt ?? '').split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].trim();
    if (key === 'user-agent') {
      if (!cur || !lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(val.toLowerCase());
      lastWasAgent = true;
    } else if ((key === 'allow' || key === 'disallow') && cur) {
      lastWasAgent = false;
      if (val !== '') cur.rules.push({ allow: key === 'allow', pattern: val });
    } else lastWasAgent = false;
  }
  return groups;
}

function patternToRegExp(p) {
  const esc = p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp('^' + (esc.endsWith('\\$') ? esc.slice(0, -2) + '$' : esc));
}

/** Czy nasz bot może pobrać ścieżkę (wraz z query)? Grupa dla naszego produktu, w razie braku `*`; najdłuższa reguła wygrywa, remis = Allow. */
export function robotsAllows(groups, pathWithQuery, product = PRODUCT) {
  const p = product.toLowerCase();
  const own = groups.filter((g) => g.agents.includes(p));
  const use = own.length ? own : groups.filter((g) => g.agents.includes('*'));
  if (!use.length) return true;
  let best = null;
  for (const g of use) {
    for (const r of g.rules) {
      if (!patternToRegExp(r.pattern).test(pathWithQuery)) continue;
      if (!best || r.pattern.length > best.pattern.length || (r.pattern.length === best.pattern.length && r.allow)) best = r;
    }
  }
  return best ? best.allow : true;
}

// ======================================================================================
// Pobieranie (grzecznie: robots.txt, UA, timeout, jedna ponowna próba)
// ======================================================================================
export class RobotsBlocked extends Error {}
const robotsCache = new Map();

async function rawFetch(url, { binary = false } = {}) {
  let last;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 5000));
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: binary ? 'application/pdf,*/*' : 'text/html,*/*' }, redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (res.status >= 500) { last = new Error(`HTTP ${res.status} ${url}`); continue; }
      return res;
    } catch (e) { last = e; }
  }
  throw last;
}

async function robotsFor(origin) {
  if (!robotsCache.has(origin)) {
    robotsCache.set(origin, (async () => {
      const res = await rawFetch(`${origin}/robots.txt`).catch(() => null);
      if (!res) return null;                    // nie da się odczytać → ostrożnie: blokada
      if (res.status >= 400 && res.status < 500) return [];  // brak robots.txt = wolno
      if (!res.ok) return null;
      return parseRobots(await res.text());
    })());
  }
  return robotsCache.get(origin);
}

/** GET z poszanowaniem robots.txt. Zwraca tekst albo Uint8Array (binary); rzuca RobotsBlocked lub Error. */
export async function politeGet(url, opts = {}) {
  const u = new URL(url);
  const groups = await robotsFor(u.origin);
  if (groups === null) throw new RobotsBlocked(`nie udało się odczytać robots.txt ${u.origin} – pomijam`);
  if (!robotsAllows(groups, u.pathname + u.search)) throw new RobotsBlocked(`robots.txt ${u.origin} nie pozwala na ${u.pathname}`);
  const res = await rawFetch(url, opts);
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  if (opts.binary) {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length > MAX_PDF_BYTES) throw new Error(`plik za duży (${buf.length} B)`);
    return buf;
  }
  return res.text();
}

// ======================================================================================
// Szukanie linku do komunikatu (po tekście linku / nazwie pliku, nigdy po stałym URL-u)
// ======================================================================================
export function decodeHtml(s) {
  return String(s)
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;|&#xa0;/gi, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

const linkTextRe = (year) => new RegExp(`Komunikat o harmonogramie egzamin\\p{L}* w ${year}`, 'iu');
const anyHarmonogramRe = /harmonogram/i;

/** Wszystkie linki <a> ze strony/fragmentu: [{ url, text }] (http → https, względne → bezwzględne). */
export function allLinks(html, base) {
  const out = [];
  for (const m of String(html).matchAll(/<a\s[^>]*?href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    let url;
    try { url = new URL(decodeHtml(m[1]).replace(/^http:/, 'https:'), base).href; } catch { continue; }
    const fileName = /data-document-file-name="([^"]*)"/i.exec(m[2]);
    out.push({ url, text: decodeHtml(fileName ? fileName[1] : m[2]) });
  }
  return out;
}

/** Linki do komunikatu o harmonogramie na dany rok. */
export function findLinks(html, year, base) {
  const out = [];
  const seen = new Set();
  for (const l of allLinks(html, base)) {
    let name = l.url;
    try { name = decodeURIComponent(l.url); } catch { /* zostaje */ }
    const nameHit = anyHarmonogramRe.test(name) && /\.pdf/i.test(name) && new RegExp(`(?<!\\d)${year}(?!\\d)`).test(name);
    if ((linkTextRe(year).test(l.text) || nameHit) && !seen.has(l.url)) { seen.add(l.url); out.push(l); }
  }
  return out;
}

/** Czy lista linków zawiera jakikolwiek komunikat o harmonogramie (dowolny rok)? Odróżnia „jeszcze nie ma” od „strona się zmieniła”. */
export function hasAnyHarmonogram(html, base) {
  return allLinks(html, base).some((l) => /Komunikat o harmonogramie/i.test(l.text) || (anyHarmonogramRe.test(l.url) && /\.pdf/i.test(l.url)));
}

/** Adresy fragmentów z listą plików na egzaminy.gov.pl (z podpisem, więc czytane ze strony). */
export function fragmentUrls(html, base) {
  return [...String(html).matchAll(/data-document-group-url="([^"]+)"/g)].map((m) => new URL(decodeHtml(m[1]), base).href);
}

// ======================================================================================
// Tekst PDF → dane
// ======================================================================================
export async function pdfText(data) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data, useSystemFonts: true, isEvalSupported: false, verbosity: 0 }).promise;
  let t = '';
  for (let p = 1; p <= doc.numPages; p++) t += ' ' + (await (await doc.getPage(p)).getTextContent()).items.map((i) => i.str).join(' ');
  await doc.destroy();
  return t;
}

/** pdfjs tnie liczby i słowa („202 7”, „1 0 maja”, „s ierpnia”) – sklejamy. */
export function normalize(t) {
  t = String(t).replace(/\s+/g, ' ');
  t = t.replace(/\b(20\d) (\d)\b/g, '$1$2');
  t = t.replace(/\b([0-3]) (\d) (?=[a-ząćęłńóśźż])/giu, '$1$2 ');
  t = t.replace(/\bs ierpnia\b/g, 'sierpnia').replace(/\bs tycznia\b/g, 'stycznia').replace(/\bst ycznia\b/g, 'stycznia');
  return t;
}

const spaced = (s) => new RegExp(s.replace(/ /g, '').split('').join(' ?'), 'u');
const dateRe = '(\\d{1,2}) (' + MONTHS.join('|') + ') (20\\d\\d)';
const toDate = (d, mName, y) => iso(+y, MONTHS.indexOf(mName), +d);
const checkWeekday = (isoDate, wd) => WD[new Date(isoDate + 'T12:00:00Z').getUTCDay()] === wd;

/** Czysty parser tekstu komunikatu (surowy lub znormalizowany) → { year, published, updates, headerYear, e8, matura, warnings }. */
export function parseHarmonogram(rawText, year) {
  const t = normalize(rawText);
  const res = { year, warnings: [] };
  const pub = t.match(new RegExp('Data publikacji dokumentu: ' + dateRe));
  res.published = pub ? toDate(pub[1], pub[2], pub[3]) : null;
  const upd = [...t.matchAll(new RegExp('Aktualizacja (?:nr )?\\d?\\.? ?: ?' + dateRe, 'g'))].map((m) => toDate(m[1], m[2], m[3]));
  res.updates = [...new Set(upd)];
  const head = t.match(/w sprawie harmonogramu przeprowadzania egzaminu ósmoklasisty oraz egzaminu maturalnego w (20\d\d) roku/);
  res.headerYear = head ? +head[1] : null;
  if (res.headerYear !== year) res.warnings.push(`rok w nagłówku komunikatu (${res.headerYear ?? 'brak'}) jest inny niż oczekiwany (${year})`);

  // E8: sekcja „HARMONOGRAM EGZAMINU ÓSMOKLASISTY” → pierwsze 3 pozycje (termin główny, wiosna)
  const e8Start = t.search(/H ?ARMONOGRAM EGZAMINU ÓSMOKLASISTY/);
  const e8End = t.search(/CZAS TRWANIA EGZAMINU ÓSMOKLASISTY/);
  const e8 = e8Start >= 0 ? t.slice(e8Start, e8End > e8Start ? e8End : undefined) : '';
  const item = new RegExp('(język polski|matematyka|język obcy nowożytny) – ' + dateRe + ' r\\. \\( ?(\\p{L}+) ?\\) – godz\\. ?(\\d{1,2}:\\d\\d)', 'gu');
  const rows = [...e8.matchAll(item)].map((m) => ({ subject: m[1], date: toDate(m[2], m[3], m[4]), weekday: m[5], hour: m[6] }));
  rows.forEach((r) => { if (!checkWeekday(r.date, r.weekday)) res.warnings.push(`E8: dzień tygodnia (${r.weekday}) nie pasuje do daty ${r.date}`); });
  const g = (a) => (a.length === 3 && a[0].subject === 'język polski' && a[1].subject === 'matematyka' && a[2].subject === 'język obcy nowożytny') ? a : null;
  res.e8 = { raw: rows.length };
  const main = g(rows.slice(0, 3));
  if (main) res.e8.main = { polish: main[0].date, maths: main[1].date, foreign: main[2].date, hours: main.map((r) => r.hour) };
  else res.warnings.push('E8: nie znaleziono 3 pozycji terminu głównego (polski, matematyka, język obcy)');
  const extra = g(rows.slice(6, 9));
  if (extra) res.e8.extra = { polish: extra[0].date, maths: extra[1].date, foreign: extra[2].date };

  // Matura: sekcja „…W TERMINIE GŁÓWNYM” → „Część pisemna …” → wiersze „D dzień przedmiot – pp”
  const mStart = t.search(spaced('HARMONOGRAM EGZAMINU MATURALNEGO W TERMINIE GŁÓWNYM'));
  const mEnd = t.search(spaced('HARMONOGRAM EGZAMINU MATURALNEGO W TERMINIE DODATKOWYM'));
  const mSec = mStart >= 0 ? t.slice(mStart, mEnd > mStart ? mEnd : undefined) : '';
  const wr = mSec.search(/Część pisemna egzaminu maturalnego/);
  const wrt = wr >= 0 ? mSec.slice(wr) : '';
  const mon = wrt.match(/Część pisemna egzaminu maturalnego (Maj|Kwiecień|Czerwiec)/i);
  const mi = mon ? MONTH_NOM.indexOf(mon[1].toLowerCase()) : -1;
  if (mi < 0) res.warnings.push('Matura: nie znaleziono miesiąca części pisemnej');
  const wdRe = WD.slice(1).concat(WD[0]).join('|');
  res.matura = {};
  for (const [key, subj] of [['polishPP', 'język polski'], ['mathsPP', 'matematyka'], ['englishPP', 'język angielski']]) {
    const m = wrt.match(new RegExp('(\\d{1,2}) (' + wdRe + ') ' + subj + ' – pp'));
    if (m && mi >= 0) {
      const d = iso(year, mi, +m[1]);
      res.matura[key] = d;
      if (!checkWeekday(d, m[2])) res.warnings.push(`Matura: dzień tygodnia (${m[2]}) nie pasuje do daty ${d}`);
    } else res.warnings.push(`Matura: brak wiersza „${subj} – pp”`);
  }
  res.matura.hourPolish = /Godzina 9:00/.test(wrt) ? '9:00' : null;
  // Dodatkowe daty (dla FAQ w aplikacji): nigdy nie blokują dat podstawowych, braki trafiają do `notes` (ostrzeżenia w logu).
  const more = parseDates(t, year);
  res.dates = more.dates;
  res.notes = more.notes;
  return res;
}

// ======================================================================================
// Dodatkowe daty z komunikatu (pole `dates` w terminy.json) – każda osobno, błąd jednej nie psuje reszty
// ======================================================================================
const WD_ROW = WD.slice(1).concat(WD[0]).join('|');
const monthOf = (isoDate) => Number(isoDate.slice(5, 7));
const dtIso = (isoDate, hour) => {
  const [h, m] = hour.split(':').map(Number);
  return `${isoDate}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+02:00`; // maj–wrzesień = czas letni
};

/** Wiersze tabeli dni pisemnych („4 wtorek …”) z fragmentu tekstu: [{ date, day }] w kolejności; zły dzień tygodnia = wiersz pominięty + ostrzeżenie. */
function weekdayRows(chunk, year, month, notes, label) {
  const rows = [];
  for (const m of chunk.matchAll(new RegExp('(?<![\\d,])(\\d{1,2}) (' + WD_ROW + ') (?=\\p{L})', 'gu'))) {
    const d = iso(year, month, +m[1]);
    if (new Date(d + 'T12:00:00Z').getUTCMonth() !== month) continue;
    if (!checkWeekday(d, m[2])) { notes.push(`${label}: dzień tygodnia (${m[2]}) nie pasuje do daty ${d} – wiersz pominięty`); continue; }
    rows.push(d);
  }
  return rows;
}

/**
 * Odczytuje z tekstu komunikatu daty potrzebne aplikacji poza „startem” egzaminu (terminy dodatkowe, wyniki, ustne, poprawka).
 * Zwraca { dates: { e8: {...}, matura: {...} }, notes: [ostrzeżenia] }. Brakujące/niepewne pola są pomijane (z ostrzeżeniem).
 */
export function parseDates(t, year) {
  const notes = [];
  const e8 = {};
  const matura = {};
  const set = (obj, key, value, label, okMonths) => {
    if (!value) { notes.push(`${label}: nie znaleziono`); return; }
    if (!value.startsWith(String(year))) { notes.push(`${label}: ${value} nie jest w roku ${year} – pominięto`); return; }
    if (okMonths && !okMonths.includes(monthOf(value))) { notes.push(`${label}: ${value} poza oczekiwanym miesiącem – pominięto`); return; }
    obj[key] = value;
  };
  const after = (re, from = 0) => { const i = t.slice(from).search(re); return i < 0 ? -1 : i + from; };
  const firstDate = (src, re) => { const m = src.match(re); return m ? toDate(m[1], m[2], m[3]) : null; };

  // ---- E8 ----
  const e8Start = t.search(/H ?ARMONOGRAM EGZAMINU Ó ?SMOKLASISTY/);
  const e8End = t.search(/CZAS TRWANIA EGZAMINU Ó ?SMOKLASISTY/);
  const e8Sec = e8Start >= 0 ? t.slice(e8Start, e8End > e8Start ? e8End : undefined) : '';
  const item = new RegExp('(język polski|matematyka|język obcy nowożytny) – ' + dateRe + ' r\\. \\( ?(\\p{L}+) ?\\) – godz\\. ?(\\d{1,2}:\\d\\d)', 'gu');
  const rows = [...e8Sec.matchAll(item)].map((m) => ({ subject: m[1], date: toDate(m[2], m[3], m[4]), weekday: m[5], hour: m[6] }));
  const trio = (a) => a.length === 3 && a[0].subject === 'język polski' && a[1].subject === 'matematyka' && a[2].subject === 'język obcy nowożytny'
    && a.every((r) => checkWeekday(r.date, r.weekday));
  const names = ['polski', 'matematyka', 'obcy'];
  const main = rows.slice(0, 3);
  if (trio(main)) main.forEach((r, i) => set(e8, names[i], dtIso(r.date, r.hour), `E8 ${names[i]}`, [5]));
  else notes.push('E8: termin główny – nie udało się odczytać trzech dni');
  const extra = rows.slice(6, 9);
  if (trio(extra)) {
    const dod = {};
    extra.forEach((r, i) => set(dod, names[i], dtIso(r.date, r.hour), `E8 dodatkowy ${names[i]}`, [6]));
    if (Object.keys(dod).length === 3) e8.dodatkowy = dod;
  } else notes.push('E8: termin dodatkowy – nie udało się odczytać trzech dni');
  const e8Res = firstDate(t, new RegExp('Termin ogłaszania wyników egzaminu ósmoklasisty[^.]*?szkołom ' + dateRe + ' r\\.'));
  set(e8, 'wyniki', e8Res, 'E8 wyniki', [6, 7]);

  // ---- matura: termin główny ----
  const mStart = t.search(spaced('HARMONOGRAM EGZAMINU MATURALNEGO W TERMINIE GŁÓWNYM'));
  const mEnd = t.search(spaced('HARMONOGRAM EGZAMINU MATURALNEGO W TERMINIE DODATKOWYM'));
  const mSec = mStart >= 0 ? t.slice(mStart, mEnd > mStart ? mEnd : undefined) : '';
  const ustI = mSec.search(/Część ustna egzaminu maturalnego/);
  const pisI = mSec.search(/Część pisemna egzaminu maturalnego/);
  const mon = mSec.slice(pisI >= 0 ? pisI : 0).match(/Część pisemna egzaminu maturalnego (Maj|Kwiecień|Czerwiec)/i);
  const mi = mon ? MONTH_NOM.indexOf(mon[1].toLowerCase()) : -1;
  const wrt = pisI >= 0 ? mSec.slice(pisI) : '';
  if (mi === 4) {
    const pp = (subj) => { const m = wrt.match(new RegExp('(?<![\\d,])(\\d{1,2}) (' + WD_ROW + ') ' + subj + ' – pp')); return m ? { d: iso(year, mi, +m[1]), wd: m[2] } : null; };
    const hour = /Godzina 9:00/.test(wrt) ? '9:00' : null;
    for (const [key, subj] of [['polski', 'język polski'], ['matematyka', 'matematyka'], ['obcy', 'język angielski']]) {
      const r = pp(subj);
      if (r && hour && checkWeekday(r.d, r.wd)) set(matura, key, dtIso(r.d, hour), `Matura ${key} pp`, [5]);
      else notes.push(`Matura ${key} pp: nie udało się odczytać dnia lub godziny`);
    }
    const days = weekdayRows(wrt, year, mi, notes, 'Matura pisemna');
    const obcyD = matura.obcy?.slice(0, 10);
    const next = obcyD ? days.find((d) => d > obcyD) : null;
    set(matura, 'rozszerzoneOd', next, 'Matura: pierwszy dzień po języku obcym', [5]);
    set(matura, 'pisemneDo', days.length ? days[days.length - 1] : null, 'Matura: ostatni dzień części pisemnej', [5]);
  } else notes.push('Matura: nie znaleziono tabeli dni części pisemnej w maju');
  // część ustna: język polski „7 – 8 , 10 – 13 … maja (17 dni)”, języki obce „od 6 do 31 maja”
  if (ustI >= 0 && pisI > ustI) {
    const oral = mSec.slice(ustI, pisI);
    const pol = oral.match(/Część ustna egzaminu maturalnego (.*?) maja \(\d+ dni\)/);
    const obce = oral.match(/od (\d{1,2}) do (\d{1,2}) maja/);
    const nums = [...(pol ? pol[1].match(/\d{1,2}/g) : []) ?? [], ...(obce ? [obce[1], obce[2]] : [])].map(Number).filter((n) => n >= 1 && n <= 31);
    if (pol && obce && nums.length >= 4) {
      set(matura, 'ustneOd', iso(year, 4, Math.min(...nums)), 'Matura ustne (początek)', [5]);
      set(matura, 'ustneDo', iso(year, 4, Math.max(...nums)), 'Matura ustne (koniec)', [5]);
    } else notes.push('Matura: nie udało się odczytać okresu części ustnej');
  } else notes.push('Matura: nie znaleziono opisu części ustnej');

  // ---- matura: termin dodatkowy (czerwiec) ----
  const dodSec = mEnd >= 0 ? t.slice(mEnd) : '';
  const resI = dodSec.search(spaced('TERMIN OGŁASZANIA WYNIKÓW EGZAMINU MATURALNEGO W TERMINIE GŁÓWNYM I DODATKOWYM'));
  const dod = resI >= 0 ? dodSec.slice(0, resI) : dodSec.slice(0, 6000);
  const dodO = dod.match(/Część ustna egzaminu maturalnego (\d{1,2}) – (\d{1,2}) czerwca/);
  const dodW = dod.search(/Część pisemna egzaminu maturalnego Czerwiec/);
  const dodTab = dodW >= 0 ? dod.slice(dodW).split(/Informacja o miejscach/)[0] : '';
  const dodDays = weekdayRows(dodTab, year, 5, notes, 'Matura dodatkowy');
  const md = {};
  set(md, 'od', dodDays[0] ?? null, 'Matura dodatkowy: początek części pisemnej', [6]);
  set(md, 'do', dodDays.length ? dodDays[dodDays.length - 1] : null, 'Matura dodatkowy: koniec części pisemnej', [6]);
  set(md, 'ustneOd', dodO ? iso(year, 5, +dodO[1]) : null, 'Matura dodatkowy: początek części ustnej', [6]);
  set(md, 'ustneDo', dodO ? iso(year, 5, +dodO[2]) : null, 'Matura dodatkowy: koniec części ustnej', [6]);
  if (Object.keys(md).length) matura.dodatkowy = md;

  // ---- matura: wyniki (termin główny i dodatkowy) ----
  const resSec = resI >= 0 ? dodSec.slice(resI) : '';
  set(matura, 'wyniki', firstDate(resSec, new RegExp('Termin ogłaszania wyników egzaminu maturalnego ' + dateRe + ' r\\.')), 'Matura wyniki', [7]);

  // ---- matura: termin poprawkowy ----
  const popI = after(spaced('HARMONOGRAM EGZAMINU MATURALNEGO W TERMINIE POPRAWKOWYM'));
  const pop = popI >= 0 ? t.slice(popI) : '';
  const pw = pop.match(new RegExp('Część pisemna – ' + dateRe + ' r\\. \\( ?(\\p{L}+) ?\\) ?, godz\\. ?(\\d{1,2}:\\d\\d)', 'u'));
  if (pw && checkWeekday(toDate(pw[1], pw[2], pw[3]), pw[4])) set(matura, 'poprawkowa', dtIso(toDate(pw[1], pw[2], pw[3]), pw[5]), 'Matura poprawkowa (pisemna)', [8]);
  else notes.push('Matura poprawkowa (pisemna): nie udało się odczytać');
  const pu = pop.match(new RegExp('Część ustna \\([^)]*\\) – ' + dateRe + ' r\\. \\( ?(\\p{L}+) ?\\)', 'u'));
  if (pu && checkWeekday(toDate(pu[1], pu[2], pu[3]), pu[4])) set(matura, 'poprawkowaUstna', toDate(pu[1], pu[2], pu[3]), 'Matura poprawkowa (ustna)', [8]);
  else notes.push('Matura poprawkowa (ustna): nie udało się odczytać');
  set(matura, 'poprawkowaMiejsce', firstDate(pop, new RegExp('w terminie do ' + dateRe + ' r\\.')), 'Matura poprawkowa (miejsce egzaminu)', [8]);
  const allRes = [...pop.matchAll(new RegExp('Termin ogłaszania wyników egzaminu maturalnego ' + dateRe + ' r\\.', 'g'))];
  set(matura, 'wynikiPoprawkowa', allRes.length ? toDate(...allRes[allRes.length - 1].slice(1, 4)) : null, 'Matura wyniki poprawki', [9]);

  const order = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
  return {
    dates: {
      e8: order(e8, ['polski', 'matematyka', 'obcy', 'dodatkowy', 'wyniki']),
      matura: order(matura, ['polski', 'matematyka', 'obcy', 'rozszerzoneOd', 'pisemneDo', 'ustneOd', 'ustneDo', 'dodatkowy', 'poprawkowa', 'poprawkowaUstna', 'poprawkowaMiejsce', 'wyniki', 'wynikiPoprawkowa']),
    },
    notes,
  };
}

/** Walidacja wyniku parsera; zwraca listę problemów (pusta = wszystko spójne). */
export function validate(p, year) {
  const bad = [...p.warnings];
  const may = (d) => typeof d === 'string' && d.startsWith(`${year}-05-`);
  if (!p.published) bad.push('brak zdania „Data publikacji dokumentu” w komunikacie');
  const m = p.e8?.main;
  if (m) {
    for (const [k, d] of [['polski', m.polish], ['matematyka', m.maths], ['język obcy', m.foreign]]) if (!may(d)) bad.push(`E8 ${k}: ${d} nie jest w maju ${year}`);
    if (!m.hours.every((h) => h === '9:00')) bad.push(`E8: godzina rozpoczęcia inna niż 9:00 (${m.hours.join(', ')})`);
    if (!(m.polish < m.maths && m.maths < m.foreign)) bad.push('E8: kolejność dni (polski → matematyka → język obcy) jest nieoczekiwana');
  } else bad.push('E8: brak terminu głównego');
  const mt = p.matura ?? {};
  for (const [k, d] of [['język polski pp', mt.polishPP], ['matematyka pp', mt.mathsPP], ['język angielski pp', mt.englishPP]]) {
    if (!d) continue;
    if (!may(d)) bad.push(`Matura ${k}: ${d} nie jest w maju ${year}`);
  }
  if (!mt.polishPP) bad.push('Matura: nie znaleziono początku (język polski pp)');
  if (mt.hourPolish !== '9:00') bad.push('Matura: nie znaleziono godziny 9:00 przy części pisemnej');
  if (mt.polishPP && m && !(mt.polishPP < m.polish)) bad.push('Matura zaczyna się nie wcześniej niż E8 – układ komunikatu się zmienił?');
  return [...new Set(bad)];
}

// ======================================================================================
// terminy.json
// ======================================================================================
/** Wpisy do terminy.json z wyniku parsera (E8: pierwszy egzamin polski; matura: polski pp, 9:00 – w maju czas letni +02:00). */
export function entriesFromParsed(p, year) {
  const entries = {
    e8: { year, start: `${p.e8.main.polish}T09:00:00+02:00`, label: `Egzamin ósmoklasisty ${year}`, first: 'język polski' },
    matura: { year, start: `${p.matura.polishPP}T09:00:00+02:00`, label: `Matura ${year}`, first: 'język polski (poziom podstawowy)' },
  };
  // pole opcjonalne `dates` (daty do FAQ w aplikacji) – tylko to, co udało się odczytać
  for (const kind of ['e8', 'matura']) if (p.dates?.[kind] && Object.keys(p.dates[kind]).length) entries[kind].dates = p.dates[kind];
  return entries;
}

export const sameYearEntry = (data, kind, year) => (Array.isArray(data?.[kind]) ? data[kind] : []).find((e) => e?.year === year) ?? null;
export const hasYear = (data, year) => ['e8', 'matura'].every((k) => sameYearEntry(data, k, year));
/** JSON z posortowanymi kluczami – do porównywania pola `dates` niezależnie od kolejności. */
const stable = (v) => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));
const sameEntry = (a, b) => !!a && !!b && a.start === b.start && a.label === b.label && a.first === b.first && stable(a.dates ?? {}) === stable(b.dates ?? {});
export const sameDates = (data, year, entries) => sameEntry(sameYearEntry(data, 'e8', year), entries.e8) && sameEntry(sameYearEntry(data, 'matura', year), entries.matura);

/** Nowe dane: wpisy na dany rok podmienione, pozostałe lata zostają. */
export function applyEntries(data, year, entries, { today, source }) {
  const out = { ...data, updated: today, source };
  for (const kind of ['e8', 'matura']) {
    const rest = (Array.isArray(data?.[kind]) ? data[kind] : []).filter((e) => e?.year !== year);
    out[kind] = [...rest, entries[kind]].sort((a, b) => a.year - b.year);
  }
  return out;
}

/** Zapis z jednym wpisem w linii (czytelne różnice w gitcie). */
export function serialize(data) {
  const field = ([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`;
  // daty szczegółowe (`dates`) w osobnych liniach, żeby różnice w gitcie były czytelne
  const datesBlock = (d) => '{\n' + Object.entries(d).map(([k, v]) => `        ${JSON.stringify(k)}: ${v && typeof v === 'object' ? '{ ' + Object.entries(v).map(field).join(', ') + ' }' : JSON.stringify(v)}`).join(',\n') + '\n      }';
  const one = (e) => {
    const { dates, ...core } = e;
    const base = Object.entries(core).map(field).join(', ');
    return dates && Object.keys(dates).length ? `{ ${base},\n      "dates": ${datesBlock(dates)} }` : `{ ${base} }`;
  };
  const list = (a) => (a?.length ? '[\n' + a.map((e) => '    ' + one(e)).join(',\n') + '\n  ]' : '[]');
  const lines = [
    `  "updated": ${JSON.stringify(data.updated ?? '')}`,
    `  "checked": ${JSON.stringify(data.checked ?? '')}`,
    `  "source": ${JSON.stringify(data.source ?? '')}`,
    `  "e8": ${list(data.e8)}`,
    `  "matura": ${list(data.matura)}`,
  ];
  return '{\n' + lines.join(',\n') + '\n}\n';
}

// ======================================================================================
// Zgłoszenia problemów (plik dla workflow → GitHub Issue)
// ======================================================================================
export const problemSuspicious = (year, details) => ({
  title: `Automat terminów CKE: wymaga sprawdzenia (${year})`,
  body: [
    `Automat nie zmienił dat w \`terminy.json\`, bo wynik sprawdzenia harmonogramu CKE na ${year} budzi wątpliwości.`,
    '',
    ...details.map((d) => `- ${d}`),
    '',
    'Co zrobić: otwórz aktualny komunikat CKE („Komunikat o harmonogramie egzaminów”) na https://egzaminy.gov.pl/egzamin-osmoklasisty/harmonogram,',
    'sprawdź daty i w razie potrzeby popraw `terminy.json` ręcznie (edytor w przeglądarce na GitHubie). Jeśli CKE zmieniło układ strony lub PDF-a, trzeba dostosować `sprawdz.mjs`.',
  ].join('\n'),
});
export const problemNotPublished = (year) => ({
  title: `CKE nie opublikowało jeszcze harmonogramu na ${year}`,
  body: [
    `Po ostatnim zaplanowanym sprawdzeniu (1 września) na stronie CKE nadal nie ma komunikatu o harmonogramie egzaminów na ${year}, a w \`terminy.json\` brakuje dat na ten rok.`,
    '',
    'Automat sprawdza dalej (15 października, 5 lutego i raz w miesiącu). Gdy komunikat się pojawi, daty zostaną dopisane same; Issue można wtedy zamknąć.',
    'Do tego czasu aplikacja pokazuje przybliżony termin policzony z poprzedniego roku.',
  ].join('\n'),
});

// ======================================================================================
// Całość: sprawdzenie → decyzja
// ======================================================================================
/**
 * Czysta decyzja. Wejście: dzisiejsza data, bieżące dane, wynik wyszukiwania:
 *   found = { status: 'ok', url, parsed, problems } | { status: 'brak' } | { status: 'problem', details: [...] }
 * Wyjście: { data, problem, note }
 */
export function decide({ today, current, year, found }) {
  const base = { ...current, checked: today };
  if (found.status === 'ok') {
    if (found.problems.length) return { data: base, problem: problemSuspicious(year, found.problems), note: `podejrzany wynik: ${found.problems.join('; ')}` };
    const entries = entriesFromParsed(found.parsed, year);
    if (sameDates(current, year, entries)) return { data: base, problem: null, note: `daty na ${year} bez zmian` };
    return { data: applyEntries(base, year, entries, { today, source: found.url }), problem: null, note: `ZAKTUALIZOWANO daty na ${year}`, changed: true };
  }
  if (found.status === 'brak') {
    const late = Number(today.slice(5, 7)) >= 9; // od 1 września (ostatnie zaplanowane sprawdzenie) wzwyż
    if (late && !hasYear(current, year)) return { data: base, problem: problemNotPublished(year), note: `brak komunikatu na ${year} po 1 września` };
    return { data: base, problem: null, note: `komunikat na ${year} jeszcze nie opublikowany` };
  }
  return { data: base, problem: problemSuspicious(year, found.details), note: `problem: ${found.details.join('; ')}` };
}

async function listCandidates(pages, year, log) {
  const state = { candidates: [], anyPageOk: false, anyHarmonogram: false, blocked: [], errors: [] };
  for (const page of pages) {
    let html;
    try { html = await politeGet(page); } catch (e) {
      (e instanceof RobotsBlocked ? state.blocked : state.errors).push(`${page}: ${e.message}`);
      log(`  ${page} → ${e.message}`);
      continue;
    }
    state.anyPageOk = true;
    const htmls = [[html, page]];
    const frags = fragmentUrls(html, page).slice(0, MAX_FRAGMENTS);
    if (!frags.length) log(`  ${page}: brak fragmentów z listą plików`);
    for (const f of frags) {
      // fragmenty o formularzach pomijamy; reszta to listy komunikatów
      if (/type=forms/.test(f)) continue;
      try { htmls.push([await politeGet(f), f]); } catch (e) { state.errors.push(`${f}: ${e.message}`); }
    }
    for (const [h, base] of htmls) {
      if (hasAnyHarmonogram(h, base)) state.anyHarmonogram = true;
      for (const l of findLinks(h, year, base)) if (!state.candidates.some((c) => c.url === l.url)) state.candidates.push(l);
    }
    log(`  ${page}: kandydatów łącznie ${state.candidates.length}`);
    if (state.candidates.length) break;
  }
  return state;
}

/** Szuka, pobiera i waliduje komunikat na dany rok. Nie rzuca wyjątków (błędy → status 'problem'). */
export async function sprawdzRok(year, log = () => {}) {
  let st = await listCandidates(pagesEgzaminy(), year, log);
  if (!st.candidates.length) {
    // egzaminy.gov.pl nie dało odpowiedzi „jest/nie ma” → próbujemy cke.gov.pl, o ile robots.txt pozwala (dziś: nie)
    const definitive = st.anyPageOk && st.anyHarmonogram;
    if (!definitive) {
      const st2 = await listCandidates(pagesCke(year), year, log);
      st = { candidates: st2.candidates, anyPageOk: st.anyPageOk || st2.anyPageOk, anyHarmonogram: st.anyHarmonogram || st2.anyHarmonogram, blocked: [...st.blocked, ...st2.blocked], errors: [...st.errors, ...st2.errors] };
    }
  }
  if (!st.candidates.length) {
    if (st.anyHarmonogram) return { status: 'brak' };
    const details = [];
    if (!st.anyPageOk) details.push('nie udało się pobrać żadnej ze stron CKE z harmonogramem (robots.txt, błąd sieci lub zmiana adresów)');
    else details.push('na stronach CKE nie ma żadnego linku „Komunikat o harmonogramie” – układ strony mógł się zmienić');
    details.push(...st.blocked.map((b) => `robots.txt: ${b}`), ...st.errors.map((e) => `błąd: ${e}`));
    return { status: 'problem', details };
  }

  const valid = [];
  const failures = [];
  for (const c of st.candidates.slice(0, MAX_CANDIDATES)) {
    try {
      const data = await politeGet(c.url, { binary: true });
      const size = data.length;
      const parsed = parseHarmonogram(await pdfText(data), year);
      const problems = validate(parsed, year);
      log(`  PDF ${c.url} (${size} B): ${problems.length ? 'PROBLEMY ' + problems.join('; ') : 'OK'}`);
      if (problems.length) failures.push({ url: c.url, problems });
      else valid.push({ url: c.url, parsed });
    } catch (e) { failures.push({ url: c.url, problems: [`nie udało się pobrać/odczytać PDF-a: ${e.message}`] }); }
  }
  if (!valid.length) return { status: 'ok', url: failures[0].url, parsed: null, problems: failures.flatMap((f) => [`${f.url}`, ...f.problems.map((p) => `  ${p}`)]) };
  // kilka poprawnych wersji (np. aktualizacja) → najnowsza wg daty publikacji/aktualizacji
  const stamp = (v) => [v.parsed.published, ...v.parsed.updates].filter(Boolean).sort().pop() ?? '';
  valid.sort((a, b) => stamp(a).localeCompare(stamp(b)));
  const best = valid[valid.length - 1];
  for (const n of best.parsed.notes ?? []) log(`  uwaga (daty dodatkowe, nie blokuje): ${n}`);
  const distinct = new Set(valid.map((v) => JSON.stringify([v.parsed.e8.main, v.parsed.matura.polishPP])));
  if (distinct.size > 1 && stamp(valid[0]) === stamp(best)) return { status: 'problem', details: ['kilka wersji komunikatu z tą samą datą ma różne terminy'] };
  return { status: 'ok', url: best.url, parsed: best.parsed, problems: [] };
}

async function main() {
  const dry = process.argv.includes('--dry');
  const today = process.env.SPRAWDZ_DZIEN ?? new Date().toISOString().slice(0, 10);
  const year = Number(process.env.SPRAWDZ_ROK) || targetYear(today);
  const log = (s) => console.log(s);
  log(`Sprawdzenie ${today}, rok docelowy ${year}`);
  const current = JSON.parse(fs.readFileSync(TERMINY_FILE, 'utf8'));
  let found;
  try { found = await sprawdzRok(year, log); } catch (e) { found = { status: 'problem', details: [`nieoczekiwany błąd skryptu: ${e?.stack ?? e}`] }; }
  const out = decide({ today, current, year, found });
  log(`Wynik: ${out.note}`);
  if (dry) { log(serialize(out.data)); if (out.problem) log(`[problem] ${out.problem.title}\n${out.problem.body}`); return; }
  fs.writeFileSync(TERMINY_FILE, serialize(out.data));
  if (fs.existsSync(PROBLEM_FILE)) fs.rmSync(PROBLEM_FILE);
  if (out.problem) fs.writeFileSync(PROBLEM_FILE, `${out.problem.title}\n${out.problem.body}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
