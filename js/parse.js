// Reads a pasted message from the teacher (WhatsApp / Webtop) and guesses
// what the event is: type, subject, date, pages and exercises.
import { addDays, weekday, pad } from './dates.js';

// For each subject: its names (strong), and words that only hint at it (weak, e.g.
// "הבנת הנקרא" also appears in English homework).
const NB = '(?<![א-ת])', NA = '(?![א-ת])';
const SUBJECTS = [
  ['מתמטיקה', 'מתמטיקה|חשבון', 'גאומטרי|הנדסה|שברים|כפל|חילוק'],
  ['שפה', `${NB}שפה${NA}|עברית|לשון`, 'הבנת הנקרא|חיבור|דקדוק'],
  ['אנגלית', 'אנגלית|english', 'vocabulary|unit|grammar'],
  ['מדעים', `מדעים|${NB}מדע${NA}`, 'ניסוי'],
  ['תנ״ך', 'תנ["״\']?ך', `${NB}תורה${NA}|פרק\\s+[א-ת]"?[א-ת]?\\s+ב`],
  ['היסטוריה', 'היסטוריה', ''],
  ['גאוגרפיה', 'גאוגרפיה|גיאוגרפיה', 'מפה'],
  ['מולדת וחברה', 'מולדת|חברה ואזרחות|מולד"?ת', ''],
  ['ערבית', 'ערבית', ''],
].map(([name, strong, weak]) => ({ name, strong: new RegExp(strong, 'i'), weak: weak ? new RegExp(weak, 'i') : null, names: strong }));
const EVENT_WORDS = 'מבחן|בוחן|מבדק|עבודה|פרויקט|פרוייקט|מצגת|פרזנטציה|הגשה|חומר';

// Which subject is the message about?
function findSubject(t, extra) {
  // 1. "מבחן באנגלית", "עבודה במדעים", "החומר למבחן בחשבון"
  for (const s of [...extra.map(n => ({ name: n, names: n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') })), ...SUBJECTS]) {
    if (new RegExp(`(?:${EVENT_WORDS})\\s+(?:ב|של\\s+|ל)?(?:${s.names})`, 'i').test(t)) return s.name;
  }
  // 2. Score: a subject's name counts 3, a hint 1; ties go to the one mentioned first.
  let best = null;
  for (const s of SUBJECTS) {
    const strong = t.match(new RegExp(s.strong.source, 'gi')) || [];
    const weak = s.weak ? t.match(new RegExp(s.weak.source, 'gi')) || [] : [];
    let score = strong.length * 3 + weak.length;
    if (s.name === 'אנגלית') {
      const latin = (t.match(/[a-z]/gi) || []).length, heb = (t.match(/[א-ת]/g) || []).length;
      if (latin > 40 && latin > heb * 0.5) score += 4; // the material itself is in English
    }
    if (!score) continue;
    const m = t.search(s.strong);
    const pos = m >= 0 ? m : 1e9;
    if (!best || score > best.score || (score === best.score && pos < best.pos)) best = { name: s.name, score, pos };
  }
  return best?.name;
}
const DAY_WORDS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];

// Bulleted lines: "* ...", "- ...", "• ...", "1. ...", "1) ..."
const BULLET = /^\s*(?:[*\-•·▪◦●○➢✔️✅]+|\d{1,2}[.)])\s*/;
const PREP_HEAD = /כיצד|איך\s+(?:מתכוננים|להתכונן|ללמוד)|מומלץ|המלצות|להתכונן|הכנה ל|דרכי למידה/;

function tidy(line) {
  let x = line.replace(BULLET, '').replace(/\s+/g, ' ').trim().replace(/[:：.]\s*$/, '');
  if (x.length > 120) { x = x.slice(0, 118); x = x.slice(0, x.lastIndexOf(' ')) + '…'; }
  return x;
}
const mostlyLatinList = x => (x.match(/[a-z]/gi) || []).length > (x.match(/[א-ת]/g) || []).length * 2 && x.includes(',');

// What to study. Prefer the teacher's "how to prepare" list; otherwise the bulleted topics.
export function extractTopics(text) {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (BULLET.test(lines[i]) || !PREP_HEAD.test(lines[i])) continue;
    const items = [];
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      if (!l.trim()) { if (items.length) { if (!BULLET.test(lines[j + 1] || '')) break; } continue; }
      if (!BULLET.test(l)) { if (items.length) break; else continue; }
      const x = tidy(l);
      if (x.length > 4) items.push(x);
    }
    if (items.length >= 2) return { items, from: 'prep' };
  }
  const items = [];
  for (const l of lines) {
    if (!BULLET.test(l)) continue;
    const x = tidy(l);
    if (x.length < 4 || mostlyLatinList(x)) continue;
    // "Reading – long explanation" → keep the topic name and a short tail
    const [head, ...rest] = x.split(/\s[–—-]\s/);
    items.push(rest.length && head.length >= 3 ? `${head} – ${rest.join(' – ')}` : x);
  }
  return items.length >= 2 ? { items: items.slice(0, 8), from: 'bullets' } : null;
}

export function parseMessage(text, today, extraSubjects = []) {
  if (!text || text.trim().length < 3) return null;
  const t = text.replace(/[‎‏]/g, '');
  const out = {};

  if (/מבחן|בוחן|מבדק/.test(t)) out.type = 'test';
  else if (/מצגת|פרזנטציה|להציג|הצגה בכיתה/.test(t)) out.type = 'presentation';
  else if (/עבודה|פרויקט|פרוייקט|להגיש|הגשה/.test(t)) out.type = 'project';
  else if (/לקרוא|קריאה|קריאת/.test(t)) out.type = 'reading';

  out.subject = findSubject(t, extraSubjects) || (extraSubjects.find(x => x && t.includes(x)));
  if (!out.subject) delete out.subject;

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

  const topics = extractTopics(t);
  if (topics) out.topics = topics.items.map(text => ({ text }));

  // Pages: "עמ' 40-55", "עמודים 40 עד 55", "דפים 12–14", "עמוד 7"
  const pages = [];
  for (const m of t.matchAll(/(?:עמ['׳"]?|עמודים|עמוד|דפים|דף)\s*:?\s*(\d{1,3})\s*(?:-|–|—|עד|ל-?)\s*(\d{1,3})/g)) {
    const a = +m[1], b = +m[2];
    if (b >= a && b - a < 300) pages.push({ label: '', from: String(a), to: String(b) });
  }
  if (!pages.length && !topics) {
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
