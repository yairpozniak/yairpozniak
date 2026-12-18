// Reads what the teacher sent (a WhatsApp / Webtop message, or the text of a Word / PDF file)
// and works out the event: type, subject, date, and what to study, with links and book pages
// attached to the topic they belong to. Rule based, no AI.
import { addDays, weekday, pad } from './dates.js';

// ---------- subject ----------
const NB = '(?<![א-ת])', NA = '(?![א-ת])';
const SUBJECTS = [
  ['מתמטיקה', 'מתמטיקה|חשבון', 'גאומטרי|גיאומטרי|הנדסה|שברים|כפל|חילוק'],
  ['שפה', `${NB}שפה${NA}|עברית|לשון`, 'הבנת הנקרא|חיבור|דקדוק'],
  ['אנגלית', 'אנגלית|english', 'vocabulary|unit|grammar'],
  ['מדעים', `מדעים|${NB}מדע${NA}`, 'ניסוי|בעלי החיים|בעלי חיים'],
  ['תנ״ך', 'תנ["״\']?ך', `${NB}תורה${NA}|פרק\\s+[א-ת]"?[א-ת]?\\s+ב`],
  ['היסטוריה', 'היסטוריה', ''],
  ['גאוגרפיה', 'גאוגרפיה|גיאוגרפיה', 'מפה'],
  ['מולדת וחברה', 'מולדת|חברה ואזרחות|מולד"?ת', ''],
  ['ערבית', 'ערבית', ''],
  ['ספרות', 'ספרות', 'שיר|סיפור קצר|יצירה'],
  ['אזרחות', 'אזרחות', 'דמוקרטיה|מגילת העצמאות'],
  ['צרפתית', 'צרפתית', ''],
].map(([name, strong, weak]) => ({ name, strong: new RegExp(strong, 'i'), weak: weak ? new RegExp(weak, 'i') : null, names: strong }));
const EVENT_WORDS = 'מבחן|בוחן|מבדק|עבודה|פרויקט|פרוייקט|מצגת|פרזנטציה|הגשה|חומר|משימת(?:\\s+ה)?\\s*הצלחה|מורה|המורה';

function findSubject(t, extra) {
  // 1. "מבחן באנגלית", "מבחן המחצית במתמטיקה", "מורה לאנגלית"
  for (const s of [...extra.map(n => ({ name: n, names: n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') })), ...SUBJECTS]) {
    if (new RegExp(`(?:${EVENT_WORDS})(?:\\s+ה[א-ת]+)?\\s+(?:ב|של\\s+|ל)?(?:${s.names})`, 'i').test(t)) return s.name;
  }
  // 2. Score: a subject's name counts 3, a hint 1; ties go to the one mentioned first.
  let best = null;
  for (const s of SUBJECTS) {
    const strong = t.match(new RegExp(s.strong.source, 'gi')) || [];
    const weak = s.weak ? t.match(new RegExp(s.weak.source, 'gi')) || [] : [];
    let score = strong.length * 3 + weak.length;
    if (s.name === 'אנגלית') {
      const latin = (t.replace(/https?:\/\/\S+/g, '').match(/[a-z]/gi) || []).length, heb = (t.match(/[א-ת]/g) || []).length;
      if (latin > 40 && latin > heb * 0.5) score += 4; // the material itself is in English
    }
    if (!score) continue;
    const m = t.search(s.strong);
    const pos = m >= 0 ? m : 1e9;
    if (!best || score > best.score || (score === best.score && pos < best.pos)) best = { name: s.name, score, pos };
  }
  return best?.name;
}

// ---------- date ----------
const DAY_WORDS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const DATE_CONTEXT = /מבחן|בוחן|מבדק|יתקיים|תתקיים|הגשה|להגיש|בתאריך|ביום|משימת|מצגת|להציג/;

function findDate(t, today) {
  const [ty, tm] = today.split('-').map(Number);
  const future = [], past = [];
  for (const line of t.split('\n')) {
    for (const m of line.matchAll(/(?<![\d.])(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?(?![\d]|\.\d)/g)) {
      const d = +m[1], mo = +m[2];
      if (d < 1 || d > 31 || mo < 1 || mo > 12) continue;
      let y = m[3] ? (+m[3] < 100 ? 2000 + +m[3] : +m[3]) : ty;
      if (!m[3] && mo < tm - 1) y = ty + 1; // "5.1" written in December means next year
      const s = `${y}-${pad(mo)}-${pad(d)}`;
      const hit = { s, ctx: DATE_CONTEXT.test(line) };
      (s >= today ? future : past).push(hit);
    }
  }
  const date = (future.find(x => x.ctx) || future[0])?.s;
  if (date) return { date };
  if (/מחרתיים/.test(t)) return { date: addDays(today, 2) };
  if (/(?<![א-ת])מחר(?![א-ת])/.test(t)) return { date: addDays(today, 1) };
  const m = t.match(/(?:ביום|יום)\s+(ראשון|שני|שלישי|רביעי|חמישי|שישי)(?:\s+הקרוב)?/);
  if (m && !past.length) {
    const want = DAY_WORDS.indexOf(m[1]);
    return { date: addDays(today, (want - weekday(today) + 7) % 7 || 7) };
  }
  const p = past.find(x => x.ctx) || past.at(-1);
  return p ? { pastDate: p.s } : {};
}

// ---------- lines and sections ----------
const BULLET = /^\s*(?:[*\-•·▪◦●○➢►✔✅☑]+)\s*/;
const NUMBER = /^\s*(?:\d{1,2}\s?[.)]|\.\d{1,2}|[א-י][.)])\s+/;
const PREP_HEAD = /כיצד|איך\s+(?:מתכוננים|להתכונן|ללמוד)|מומלץ|המלצות|להתכונן|הכנה ל|דרכי למידה/;
const URL_RE = /https?:\/\/[^\s<>"'״”)]+[^\s<>"'״”).,;:!?]/g;

function classify(raw) {
  const t = raw.replace(/\s+/g, ' ').trim();
  if (!t) return null;
  if (BULLET.test(t)) return { kind: 'bullet', t: t.replace(BULLET, '').trim() };
  if (NUMBER.test(t)) return { kind: 'num', t: t.replace(NUMBER, '').trim() };
  return { kind: 'plain', t };
}

const clean = x => x.replace(/\s+/g, ' ').trim().replace(/^[\s:–—-]+|[\s:：.,–—-]+$/g, '');

function sections(lines) {
  const L = lines.map(classify);
  const nextOf = i => { for (let j = i + 1; j < L.length; j++) if (L[j]) return L[j]; return null; };
  const blocks = [];
  let cur = null;
  L.forEach((l, i) => {
    if (!l) return;
    const nx = nextOf(i);
    const hasUrl = /https?:\/\//.test(l.t);
    if (l.kind === 'plain') {
      if (nx && nx.kind !== 'plain' && l.t.length <= 64 && !hasUrl) { cur = { head: clean(l.t), hk: 'plain', items: [] }; blocks.push(cur); }
      else cur = null;
      return;
    }
    if (l.kind === 'num' && nx?.kind === 'bullet') { cur = { head: clean(l.t), hk: 'num', items: [] }; blocks.push(cur); return; }
    if (l.kind === 'bullet' && /[:：]\s*$/.test(l.t) && nx && nx.kind !== 'plain') { cur = { head: clean(l.t), hk: 'sub', items: [] }; blocks.push(cur); return; }
    if (!cur) { cur = { head: '', hk: 'none', items: [] }; blocks.push(cur); }
    if (!hasUrl && l.t.length > 3) cur.items.push(l.t);
  });
  return blocks.filter(b => b.items.length);
}

// "חוקיות וסדרות: זיהוי כלל של..." → title + detail
function splitItem(x) {
  x = x.replace(/\s+/g, ' ').trim().replace(/[.;]\s*$/, '').trim();
  let m = x.match(/^([^:：(]{3,48}?)\s*[:：]\s+(.{4,})$/);
  if (m) return { text: clean(m[1]), detail: m[2] };
  m = x.match(/^(.{3,48}?)\s[–—-]\s(.{4,})$/);
  if (m) return { text: clean(m[1]), detail: m[2] };
  if (x.length <= 60) return { text: x };
  const paren = x.indexOf('(');
  if (paren >= 12 && paren <= 60) return { text: clean(x.slice(0, paren)), detail: x };
  let cut = x.slice(0, 56);
  cut = cut.slice(0, cut.lastIndexOf(' ')).replace(/[,،]$/, '') + '…';
  return { text: cut, detail: x };
}
const short = x => { x = x.replace(/\s+/g, ' ').trim().replace(/[.;:]\s*$/, ''); if (x.length <= 130) return x; x = x.slice(0, 128); return x.slice(0, x.lastIndexOf(' ')) + '…'; };

// ---------- matching links to topics ----------
const STOP = new Set(['של', 'על', 'עם', 'את', 'כולל', 'כגון', 'לדוגמה', 'למשל', 'בין', 'גם', 'או', 'עד', 'תרגול', 'חזרה', 'נוסף', 'נוספות', 'משימות', 'משימה', 'עמ', 'עמוד', 'עמודים', 'ספר', 'בספר', 'קישור', 'קישורים', 'דפי', 'כמו', 'זה', 'כל', 'לא', 'יותר', 'ללא', 'בעיות', 'פתרון', 'העמקה', 'במהלך', 'the', 'and']);
// All the forms a word might take: "ובשברים" → שברים, שבר, בשבר...
function forms(w) {
  const out = new Set();
  const cores = [w];
  if (/^[והבלמשכ]/.test(w) && w.length - 1 >= 3) cores.push(w.slice(1));
  if (/^[והבלמשכ]{2}/.test(w) && w.length - 2 >= 3) cores.push(w.slice(2));
  for (const c of cores) {
    out.add(c);
    if (c.length >= 5 && /(ים|ות)$/.test(c)) out.add(c.slice(0, -2));
    if (c.length >= 4 && /[התי]$/.test(c)) out.add(c.slice(0, -1));
  }
  return out;
}
function toks(s) {
  const out = [];
  for (const w of (s || '').toLowerCase().split(/[^a-zא-ת0-9]+/)) {
    if (w.length < 3 || /^\d+$/.test(w) || STOP.has(w)) continue;
    const f = forms(w);
    if (!out.some(o => [...o].some(x => f.has(x)))) out.push(f);
  }
  return out;
}
const same = (a, b) => [...a].some(x => b.has(x));
function attach(items, resources, key) {
  const tk = items.map(it => ({ title: toks(it.text), detail: toks(it.detail), group: toks(it.group) }));
  // A word found in many topics ("שברים") says less than a rare one ("חילוק").
  const spread = w => tk.filter(t => [...t.title, ...t.detail].some(x => same(x, w))).length || 1;
  const left = [];
  for (const r of resources) {
    const rt = toks(r.label);
    let best = -1, score = 0;
    tk.forEach((t, i) => {
      let s = 0;
      for (const w of rt) {
        const k = 1 / Math.sqrt(spread(w));
        if (t.title.some(x => same(x, w))) s += 2 * k;
        else if (t.detail.some(x => same(x, w))) s += 1.4 * k;
        else if (t.group.some(x => same(x, w))) s += 0.5;
      }
      if (s > score + 1e-9) { score = s; best = i; }
    });
    if (best >= 0 && score >= 1.4) (items[best][key] ||= []).push(r);
    else left.push(r);
  }
  return left;
}

// ---------- links ----------
function findLinks(lines, fileLinks) {
  const found = [];
  lines.forEach((line, i) => {
    const urls = line.match(URL_RE);
    if (!urls) return;
    let label = clean(line.replace(URL_RE, ' ').replace(/[()]/g, ' '));
    if (!label) {
      for (let j = i - 1; j >= Math.max(0, i - 2); j--) {
        const p = lines[j].trim();
        if (!p) continue;
        if (!/https?:\/\//.test(p) && p.length <= 80) label = clean(p);
        break;
      }
    }
    label = label.replace(/^רצ["״]?ב\s*/, '').replace(/^קישור(?:ים)?\s+(?:ל|ב)?/, '').replace(/^ל(?=דפי)/, '');
    if (/^(?:הורים|שלום)/.test(label)) label = '';
    for (const u of urls) found.push({ url: u, label: urls.length === 1 ? label : '' });
  });
  const byUrl = new Map();
  for (let l of [...found, ...fileLinks]) {
    if (/^https?:/.test(l.label || '')) l = { ...l, label: '' };
    const prev = byUrl.get(l.url);
    if (!prev) byUrl.set(l.url, { url: l.url, label: clean(l.label || '') });
    else if (!prev.label && l.label) prev.label = clean(l.label);
  }
  return [...byUrl.values()];
}

// ---------- pages, words, exercises ----------
const PAGE_WORD = `(?:עמ['׳"]?|עמודים|עמוד|דפים)`;
function findBookRanges(lines) {
  const out = [];
  let head = '';
  for (const line of lines) {
    if (/(?:תרגול\s+)?בספר|בחוברת/.test(line) && /:\s*$/.test(line.trim())) head = clean(line.replace(/^\s*(?:[•*\-]\s*)?(?:תרגול\s+)?(?:ב)?(?:ספר|חוברת)\s*/, ''));
    for (const m of line.matchAll(new RegExp(`([^\\n.:]{3,70}?)\\s*[:]?\\s*${PAGE_WORD}\\s*(\\d{1,3})\\s*(?:-|–|—|עד(?:\\s*${PAGE_WORD})?)\\s*(\\d{1,3})`, 'g'))) {
      const a = +m[2], b = +m[3];
      if (b < a || b - a > 300) continue;
      const label = clean(m[1].replace(/^\s*(?:[•*\-]\s*)?(?:תרגול\s+)?בספר\s*/, '').replace(/^תרגול\s+/, ''));
      // A name taken from the middle of a sentence ("מבחן ביום חמישי, ללמוד") isn't a section name.
      out.push({ label: /מבחן|בוחן|מבדק|ביום|ללמוד|לקרוא|לחזור|יתקיים|[,،]\s*$/.test(label) ? '' : label, from: a, to: b, head });
    }
  }
  return out;
}
function findPageList(t) {
  const m = t.match(new RegExp(`${PAGE_WORD}([^\\d\\n]{0,30})[:\\s]*\\n?\\s*((?:\\d{1,3}\\s*[,،]\\s*){2,}\\d{1,3})`));
  if (!m) return null;
  const list = [...new Set(m[2].split(/[,،]/).map(x => +x.trim()).filter(n => n > 0))];
  const where = /חוברת/.test(m[1]) ? 'בחוברת' : /ספר/.test(m[1]) ? 'בספר' : '';
  return { label: where, list, review: /חזרה|לחזור/.test(m[0] + t.slice(0, 400)) };
}
function findWords(lines) {
  const words = [];
  for (const l of lines) {
    const t = l.replace(BULLET, '').trim();
    let m = t.match(/^([a-z][a-z' ]{0,28}[a-z])\s*[-–—:=]\s*([א-ת][^a-z]{0,40})$/i);
    if (m) { words.push([m[1].trim(), clean(m[2])]); continue; }
    m = t.match(/^([א-ת][^a-z]{0,40}?)\s*[-–—:=]\s*([a-z][a-z' ]{0,28}[a-z])$/i);
    if (m) words.push([m[2].trim(), clean(m[1])]);
  }
  return words.length >= 4 ? words : null;
}

// Text copied out of a Word file loses its bullets. Then: the lines after "the topics are:"
// are the topics, and a short line followed by longer ones is a heading.
function plainTopics(lines) {
  const L = lines.map(l => l.replace(/\s+/g, ' ').trim());
  // "הנושאים למבחן:" — or the same heading without the colon, on a short line of its own.
  const start = L.findIndex(l => /נושא|החומר|לחזור על|ללמוד/.test(l) && (/:$/.test(l) || (l.length <= 30 && !/[.!?]$/.test(l))));
  if (start < 0) return [];
  const block = [];
  for (let i = start + 1; i < L.length; i++) {
    const l = L[i];
    if (!l) { if (block.length) break; continue; }
    if (/^(?:בהצלחה|בברכה|רצ["״]?ב|תודה)|https?:\/\//.test(l) || /עמ['׳]\s*\d/.test(l)) break;
    block.push(l);
  }
  const items = [];
  let group = '';
  // When the topics end with a period, a short line without one is the heading of the topics under it.
  const dotted = block.filter(l => /\.\s*$/.test(l)).length >= block.length / 2;
  block.forEach((l, i) => {
    const nx = block[i + 1];
    if (dotted && l.length <= 30 && !/[.!?]\s*$/.test(l) && nx && /\.\s*$/.test(nx)) { group = clean(l); return; }
    if (l.length <= 45 && /[.:]$/.test(l) && nx && nx.length > l.length + 10) { group = clean(l); return; }
    items.push({ ...splitItem(l), group });
  });
  return items.length >= 2 ? items : [];
}

// ---------- the parts of a project ----------
// "1 היכרות עם בעל החיים" / "1. ..." / "שקופית 2: ..." followed by its bullets → one part a day.
const PART_SKIP = /הנחיות|אופן ה?הגשה|שימו לב|מועד|בהצלחה|בברכה|הערכה|ציון|תזכורת/;
function projectParts(lines) {
  const L = [];
  for (let i = 0; i < lines.length; i++) {
    let l = lines[i].replace(/\s+/g, ' ').trim();
    if (!l) continue;
    // A number alone on its line belongs to the line after it.
    if (/^\d{1,2}[.)]?$/.test(l)) { const nx = (lines[i + 1] || '').trim(); if (nx) { l = `${l.replace(/[.)]/, '')}. ${nx}`; i++; } }
    L.push(l);
  }
  const numOf = l => {
    let m = l.match(/^(?:שקופית|חלק|שלב|פרק|סעיף)\s*(\d{1,2})\s*[:.)–-]?\s*(.*)$/);
    if (m) return { n: +m[1], t: m[2] };
    m = l.match(/^(\d{1,2})\s*[.):–-]?\s+([א-ת"'״׳].*)$/);
    return m && +m[1] <= 20 && !/^\d{1,2}\s+(?:שקופיות|עמודים|שורות|משפטים|דקות|ימים)/.test(l) ? { n: +m[1], t: m[2] } : null;
  };
  const isBullet = l => BULLET.test(l);
  const parts = [];
  const tips = [];
  let cur = null, sink = null, mixed = false;
  L.forEach((l, i) => {
    const num = numOf(l);
    const nx = L[i + 1] || '';
    if (num && num.t.length <= 60 && !/https?:\/\//.test(num.t)) {
      if (cur && cur.n && !cur.detail.length) mixed = true; // two headings in a row: text copied from columns
      cur = { n: num.n, text: clean(num.t), detail: [] }; parts.push(cur); sink = null; return;
    }
    if (PART_SKIP.test(l) && /[:：]$/.test(l)) { cur = null; sink = /הנחיות/.test(l) ? tips : null; return; }
    if (!isBullet(l) && l.length <= 40 && isBullet(nx) && !/[.?!]$/.test(l)) {
      if (PART_SKIP.test(l)) { cur = null; sink = /הנחיות/.test(l) ? tips : null; return; }
      cur = { n: 0, text: clean(l), detail: [] }; parts.push(cur); sink = null; return;
    }
    const body = l.replace(BULLET, '').trim();
    if (sink && isBullet(l)) { sink.push(short(body)); return; }
    if (cur && body.length > 2 && !PART_SKIP.test(body)) cur.detail.push(body);
  });
  const numbered = parts.filter(x => x.n);
  let out = numbered.length >= 2 ? numbered.sort((a, b) => a.n - b.n) : parts.filter(x => x.detail.length);
  // The same number twice (a heading copied twice): keep the first.
  out = out.filter((x, i) => !x.n || out.findIndex(y => y.n === x.n) === i);
  if (out.length < 2) return null;
  const slides = /שקופי/.test(lines.join(' '));
  return {
    items: out.slice(0, 15).map((x, i) => ({
      text: `${slides ? 'שקופית' : 'חלק'} ${x.n || i + 1}: ${x.text}`,
      ...(x.detail.length && !mixed ? { detail: short(x.detail.join(' · ')) } : {}),
    })),
    tips,
  };
}

// ---------- several events in one message ----------
// "- יום חמישי 24/12 מבחן בשפה" — one line per event, each with its own date.
export function splitEvents(text, { today, extraSubjects = [] } = {}) {
  if (!text) return [];
  const t = text.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\u00a0/g, ' ');
  const out = [];
  for (const raw of t.split(/\r?\n/)) {
    const line = raw.replace(BULLET, '').replace(NUMBER, '').trim();
    if (line.length > 120) continue;
    const type = /מבחן|בוחן|מבדק/.test(line) ? 'test' : /מצגת|פרזנטציה|להציג/.test(line) ? 'presentation' : /הגשת?|להגיש|עבודה|פרויקט/.test(line) ? 'project' : null;
    if (!type) continue;
    const d = findDate(line, today);
    if (!d.date && !d.pastDate) continue;
    // The word right after "מבחן ב…" is the subject, even one we don't know (תורה, משנה…).
    const m = line.match(/(?:מבחן|בוחן|מבדק|הגשת?|עבודה|מצגת|פרזנטציה)(?:\s+ה[א-ת]+)?\s+(?:ב|של\s+|ל)([א-ת"״׳']{2,})/);
    const lit = m?.[1].replace(/^ה(?=[א-ת]{3})/, '');
    const known = lit && SUBJECTS.find(x => new RegExp(`^(?:${x.names})$`, 'i').test(lit));
    const subject = known?.name || (lit && !/^(?:ה?יום|תאריך|כיתה|שעה)$/.test(lit) ? lit : findSubject(line, extraSubjects) || '');
    out.push({ type, subject, date: d.date || '', pastDate: d.pastDate || '', line });
  }
  const keys = new Set(out.map(e => e.type + e.subject + (e.date || e.pastDate)));
  return out.length >= 2 && keys.size >= 2 ? out : [];
}

// ---------- main ----------
/**
 * @param text   everything the teacher sent, joined (message + text of files)
 * @param opts   { today, extraSubjects, links: links found inside files [{url,label}] }
 */
export function analyze(text, { today, extraSubjects = [], links: fileLinks = [] } = {}) {
  if (!text || text.trim().length < 3) return fileLinks.length ? { links: fileLinks } : null;
  const t = text.replace(/[‎‏‪-‮⁦-⁩]/g, '').replace(/ /g, ' ');
  const lines = t.split(/\r?\n/);
  const out = {};

  const submit = /מועד\s+ה?הגשה|להגיש|תאריך\s+ה?הגשה|עבודת\s+[א-ת]/.test(t);
  if (/מבחן|בוחן|מבדק|משימת(?:\s+ה)?\s*הצלחה/.test(t) && !submit) out.type = 'test';
  else if (submit) out.type = 'project';
  else if (/מצגת|פרזנטציה|להציג|הצגה בכיתה/.test(t)) out.type = 'presentation';
  else if (/עבודה|פרויקט|פרוייקט|להגיש|הגשה/.test(t)) out.type = 'project';
  else if (/לקרוא|קריאה|קריאת/.test(t)) out.type = 'reading';

  const subj = findSubject(t, extraSubjects) || extraSubjects.find(x => x && t.includes(x));
  if (subj) out.subject = subj;
  Object.assign(out, findDate(t, today));

  // A project or presentation: its parts, one a day.
  if (out.type === 'project' || out.type === 'presentation') {
    const pp = projectParts(lines);
    if (pp) {
      out.items = pp.items;
      if (pp.tips.length) out.tips = pp.tips;
      const links = findLinks(lines, fileLinks);
      if (links.length) out.links = links;
      return out;
    }
  }

  // What to study
  const blocks = sections(lines);
  const prep = blocks.find(b => PREP_HEAD.test(b.head) && b.items.length >= 2);
  const topicBlocks = blocks.filter(b => b !== prep && (b.hk === 'plain' || b.hk === 'num') && !PREP_HEAD.test(b.head));
  let items = [];
  if (topicBlocks.length >= 2) {
    // A detailed list of topics under headings: one session per topic, the advice becomes tips.
    for (const b of blocks) {
      if (b === prep || PREP_HEAD.test(b.head)) continue;
      for (const x of b.items) items.push({ ...splitItem(x), group: b.hk === 'none' ? '' : b.head });
    }
    if (prep) out.tips = prep.items.map(short);
  } else if (prep) {
    items = prep.items.map(x => ({ text: short(x) }));
  } else {
    const all = blocks.flatMap(b => b.items).filter(x => !/^[a-z ,'.-]+$/i.test(x));
    if (all.length >= 2) items = all.slice(0, 12).map(x => splitItem(x));
  }
  if (!items.length) items = plainTopics(lines);
  items = items.filter(it => it.text && it.text.length > 2);

  const words = findWords(lines);
  if (words) out.words = words;

  const ranges = findBookRanges(lines);
  const list = findPageList(t);
  const links = findLinks(lines, fileLinks);

  if (items.length) {
    // Book pages and links go with the topic they're about; the rest stay on the event.
    if (ranges.length) out.book = ranges;
    out.links = attach(items, links.filter(l => l.label), 'links').concat(links.filter(l => !l.label));
    out.items = items;
  } else {
    if (list) out.pages = [list];
    else if (ranges.length) out.pages = ranges.map(r => ({ label: r.label, from: String(r.from), to: String(r.to) }));
    else if (!words) {
      const m = t.match(/(?:עמ['׳"]?|עמוד)\s*(\d{1,3})(?!\s*\d)/);
      if (m) out.pages = [{ label: '', from: m[1], to: m[1] }];
    }
    if (out.links = links, !links.length) delete out.links;
    const ex = t.match(/תרגילים\s*(\d{1,3})\s*(?:-|–|עד)\s*(\d{1,3})/);
    const ex2 = t.match(/(\d{1,3})\s*תרגילים/);
    if (ex && +ex[2] >= +ex[1]) out.exercises = [{ label: '', count: String(+ex[2] - +ex[1] + 1) }];
    else if (ex2) out.exercises = [{ label: '', count: ex2[1] }];
  }
  if (out.links && !out.links.length) delete out.links;

  const book = t.match(/(?:ה?ספר|את)\s*["״“”']([^"״“”'\n]{2,40})["״“”']/);
  if (out.type === 'reading' && book) {
    out.pages ||= [{ label: '', from: '', to: '' }];
    out.pages[0].label = book[1].trim();
  }
  return Object.keys(out).length ? out : null;
}
