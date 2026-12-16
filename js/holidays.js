// Israeli holidays, computed from the Hebrew calendar (Intl), plus school vacations.
import { parse, toStr, addDays, weekday } from './dates.js';

const fmt = new Intl.DateTimeFormat('en-u-ca-hebrew', { day: 'numeric', month: 'long' });
const HEB_MONTH = {
  Tishri: 'תשרי', Heshvan: 'חשוון', Kislev: 'כסלו', Tevet: 'טבת', Shevat: 'שבט', Adar: 'אדר',
  'Adar I': 'אדר א׳', 'Adar II': 'אדר ב׳', Nisan: 'ניסן', Iyar: 'אייר', Sivan: 'סיוון', Tamuz: 'תמוז', Av: 'אב', Elul: 'אלול'
};

function hebParts(s) {
  const p = fmt.formatToParts(parse(s));
  return { day: Number(p.find(x => x.type === 'day').value), month: p.find(x => x.type === 'month').value };
}

const LETTERS = [[400, 'ת'], [300, 'ש'], [200, 'ר'], [100, 'ק'], [90, 'צ'], [80, 'פ'], [70, 'ע'], [60, 'ס'], [50, 'נ'], [40, 'מ'], [30, 'ל'], [20, 'כ'], [10, 'י'], [9, 'ט'], [8, 'ח'], [7, 'ז'], [6, 'ו'], [5, 'ה'], [4, 'ד'], [3, 'ג'], [2, 'ב'], [1, 'א']];
export function gematria(n) {
  if (n === 15) return 'ט״ו';
  if (n === 16) return 'ט״ז';
  let out = '';
  for (const [v, l] of LETTERS) while (n >= v) { out += l; n -= v; }
  return out.length > 1 ? out.slice(0, -1) + '״' + out.slice(-1) : out + '׳';
}

export function hebDate(s) {
  const h = hebParts(s);
  return `${gematria(h.day)} ${HEB_MONTH[h.month] || h.month}`;
}
export const hebDay = s => gematria(hebParts(s).day);

// School vacations (elementary, Jewish sector) from the Ministry of Education calendar, 2026-27.
// Verify against the official calendar each year.
const VACATIONS = [
  ['2026-12-06', '2026-12-12', 'חופשת חנוכה'],
  ['2027-04-13', '2027-04-28', 'חופשת פסח'],
  ['2027-07-01', '2027-08-31', 'חופשת הקיץ'],
];

const cache = new Map();

// Returns { 'YYYY-MM-DD': [{ name, off }] } for one Gregorian year.
function yearHolidays(y) {
  if (cache.has(y)) return cache.get(y);
  const map = {};
  const add = (s, name, off = false) => { if (s.startsWith(String(y))) (map[s] ||= []).push({ name, off }); };
  // Scan from a little before the year so multi-day holidays crossing Jan 1 work.
  let s = `${y - 1}-12-01`;
  const end = `${y}-12-31`;
  while (s <= end) {
    const { day, month } = hebParts(s);
    const wd = weekday(s);
    const m = month === 'Adar II' ? 'Adar' : month; // Purim is in Adar II on leap years
    const isLeapAdarI = month === 'Adar I';
    if (m === 'Tishri') {
      if (day === 1 || day === 2) add(s, 'ראש השנה', true);
      if (day === 9) add(s, 'ערב יום כיפור', true);
      if (day === 10) add(s, 'יום כיפור', true);
      if (day === 15) add(s, 'סוכות', true);
      if (day >= 16 && day <= 20) add(s, 'חול המועד סוכות', true);
      if (day === 21) add(s, 'הושענא רבה', true);
      if (day === 22) add(s, 'שמחת תורה', true);
    }
    if (m === 'Kislev' && day === 25) for (let i = 0; i < 8; i++) add(addDays(s, i), `חנוכה · נר ${gematria(i + 1)}`);
    if (m === 'Shevat' && day === 15) add(s, 'ט״ו בשבט');
    if (m === 'Adar' && !isLeapAdarI && day === 14) add(s, 'פורים', true);
    if (m === 'Adar' && !isLeapAdarI && day === 15) add(s, 'שושן פורים');
    if (m === 'Nisan') {
      if (day === 14) add(s, 'ערב פסח', true);
      if (day === 15) add(s, 'פסח', true);
      if (day >= 16 && day <= 20) add(s, 'חול המועד פסח', true);
      if (day === 21) add(s, 'שביעי של פסח', true);
      // Yom HaShoah: 27 Nisan, moved off Friday/Sunday
      if ((day === 27 && wd !== 5 && wd !== 0) || (day === 26 && wd === 4) || (day === 28 && wd === 1)) add(s, 'יום השואה');
    }
    if (m === 'Iyar') {
      // Yom HaAtzmaut: 5 Iyar, moved off Fri/Sat (to Thu) and Mon (to Tue)
      const atz = (day === 5 && wd >= 2 && wd <= 4) || (day === 4 && wd === 4) || (day === 3 && wd === 4) || (day === 6 && wd === 2);
      if (atz) { add(addDays(s, -1), 'יום הזיכרון'); add(s, 'יום העצמאות', true); }
      if (day === 18) add(s, 'ל״ג בעומר', true);
      if (day === 28) add(s, 'יום ירושלים');
    }
    if (m === 'Sivan' && day === 6) add(s, 'שבועות', true);
    if (m === 'Av' && day === 9 && wd !== 6) add(s, 'תשעה באב');
    if (m === 'Av' && day === 10 && wd === 0) add(s, 'תשעה באב');
    s = addDays(s, 1);
  }
  for (const [a, b, name] of VACATIONS) {
    for (let d = a; d <= b; d = addDays(d, 1)) if (d.startsWith(String(y))) {
      const list = (map[d] ||= []);
      if (!list.some(x => x.off)) list.push({ name, off: true, vacation: true });
      else list.forEach(x => (x.off = true));
    }
  }
  cache.set(y, map);
  return map;
}

export const holidaysOn = s => yearHolidays(Number(s.slice(0, 4)))[s] || [];
export const isSchoolOff = s => holidaysOn(s).some(h => h.off);
