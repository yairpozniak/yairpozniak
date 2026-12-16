// Reads a pasted message from the teacher (WhatsApp / Webtop) and guesses
// what the event is: type, subject, date, pages and exercises.
import { addDays, weekday, pad } from './dates.js';

const SUBJECT_WORDS = [
  ['מתמטיקה', /מתמטיקה|חשבון|גאומטרי|הנדסה/],
  ['שפה', /(?<![\u05d0-\u05ea])שפה(?![\u05d0-\u05ea])|עברית|לשון|הבנת הנקרא/],
  ['אנגלית', /אנגלית|english/i],
  ['מדעים', /מדעים|מדע(?![\u05d0-\u05ea])|מדע וטכנולוגיה/],
  ['תנ״ך', /תנ["״']?ך|תורה/],
  ['היסטוריה', /היסטוריה/],
  ['גאוגרפיה', /גאוגרפיה|גיאוגרפיה/],
  ['מולדת וחברה', /מולדת|חברה ואזרחות|מולד"?ת/],
  ['ערבית', /ערבית/],
];
const DAY_WORDS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];

export function parseMessage(text, today, extraSubjects = []) {
  if (!text || text.trim().length < 3) return null;
  const t = text.replace(/[‎‏]/g, '');
  const out = {};

  if (/מבחן|בוחן|מבדק/.test(t)) out.type = 'test';
  else if (/מצגת|פרזנטציה|להציג|הצגה בכיתה/.test(t)) out.type = 'presentation';
  else if (/עבודה|פרויקט|פרוייקט|להגיש|הגשה/.test(t)) out.type = 'project';
  else if (/לקרוא|קריאה|קריאת/.test(t)) out.type = 'reading';

  for (const s of extraSubjects) if (s && t.includes(s)) { out.subject = s; break; }
  if (!out.subject) for (const [name, re] of SUBJECT_WORDS) if (re.test(t)) { out.subject = name; break; }

  // Dates: 24.12, 24/12, 24.12.26, 24/12/2026 — take the first that is today or later.
  const [ty, tm] = today.split('-').map(Number);
  for (const m of t.matchAll(/(?<!\d)(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?(?!\d)/g)) {
    const d = +m[1], mo = +m[2];
    if (d < 1 || d > 31 || mo < 1 || mo > 12) continue;
    let y = m[3] ? (+m[3] < 100 ? 2000 + +m[3] : +m[3]) : ty;
    if (!m[3] && mo < tm - 1) y = ty + 1; // e.g. "5.1" written in December means next year
    const s = `${y}-${pad(mo)}-${pad(d)}`;
    if (s >= today) { out.date = s; break; }
  }
  if (!out.date) {
    if (/מחרתיים/.test(t)) out.date = addDays(today, 2);
    else if (/(?<![\u05d0-\u05ea])מחר(?![\u05d0-\u05ea])/.test(t)) out.date = addDays(today, 1);
    else {
      const m = t.match(/(?:ביום|יום)\s+(ראשון|שני|שלישי|רביעי|חמישי|שישי)/);
      if (m) {
        const want = DAY_WORDS.indexOf(m[1]);
        let n = (want - weekday(today) + 7) % 7 || 7;
        out.date = addDays(today, n);
      }
    }
  }

  // Pages: "עמ' 40-55", "עמודים 40 עד 55", "דפים 12–14", "עמוד 7"
  const pages = [];
  for (const m of t.matchAll(/(?:עמ['׳"]?|עמודים|עמוד|דפים|דף)\s*:?\s*(\d{1,3})\s*(?:-|–|—|עד|ל-?)\s*(\d{1,3})/g)) {
    const a = +m[1], b = +m[2];
    if (b >= a && b - a < 300) pages.push({ label: '', from: String(a), to: String(b) });
  }
  if (!pages.length) {
    const m = t.match(/(?:עמ['׳"]?|עמוד)\s*(\d{1,3})(?!\s*\d)/);
    if (m) pages.push({ label: '', from: m[1], to: m[1] });
  }
  const book = t.match(/(?:ה?ספר|את)\s*["״“”']([^"״“”'\n]{2,40})["״“”']/);
  if (out.type === 'reading' && book) {
    if (pages.length) pages[0].label = book[1].trim();
    else pages.push({ label: book[1].trim(), from: '', to: '' });
  }
  if (pages.length) out.pages = pages;

  // Exercises: "תרגילים 1-12", "12 תרגילים"
  const ex = t.match(/תרגילים\s*(\d{1,3})\s*(?:-|–|עד)\s*(\d{1,3})/);
  const ex2 = t.match(/(\d{1,3})\s*תרגילים/);
  if (ex && +ex[2] >= +ex[1]) out.exercises = [{ label: '', count: String(+ex[2] - +ex[1] + 1) }];
  else if (ex2) out.exercises = [{ label: '', count: ex2[1] }];

  // Links
  const links = [...t.matchAll(/https?:\/\/[^\s<>"')]+/g)].map(m => ({ url: m[0], label: '' }));
  if (links.length) out.links = links;

  return Object.keys(out).length ? out : null;
}
