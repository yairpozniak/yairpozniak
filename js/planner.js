// Study-plan engine. Pure functions: no DOM, no storage.
// Unit of time = one 15-minute session.
import { addDays } from './dates.js';

// Tasks per day, by grade (3 = ג׳ ... 9 = ט׳)
export const DAILY_CAP = { 3: 1, 4: 1, 5: 2, 6: 4, 7: 4, 8: 5, 9: 5 };
// The rule of thumb shown to kids: how many 15-minute sessions a day.
export const SESSIONS_TIP = { 3: 'רבע שעה ביום', 4: 'רבע שעה ביום', 5: 'פעמיים רבע שעה ביום', 6: 'שלוש פעמים רבע שעה ביום, ויותר לפי הצורך', 7: 'שלוש פעמים רבע שעה ביום, ויותר לפי הצורך', 8: 'שלוש פעמים רבע שעה ביום, ויותר לפי הצורך', 9: 'שלוש פעמים רבע שעה ביום, ויותר לפי הצורך' };
// How much fits in one session for a test: pages to study / exercises to solve
// Without topics, a test's material is split into tasks of this size
// Fine portions, so pages, words and exercises can be spread evenly over the days left.
const PAGES_PER = 2, WORDS_PER = 3, EX_PER = 3;
// Pages of reading per session
const READ_RATE = { 3: 4, 4: 6, 5: 8, 6: 10, 7: 12, 8: 15, 9: 15 };
// Review sessions on the day before a test
const REVIEW = { 3: 1, 4: 1, 5: 2, 6: 2, 7: 2, 8: 2, 9: 2 };
export const EFFORT_HOURS = { S: 1, M: 2, L: 4 };

const g = grade => (grade >= 3 && grade <= 9 ? grade : 4);
// Wrapped in LTR isolates so '40–43' isn't flipped to '43–40' inside Hebrew text.
const range = (a, b) => (a === b ? `${a}` : `\u2066${a}–${b}\u2069`);

const pageList = list => {
  // [30,31,34,35,36] → "30–31, 34–36"
  const out = [];
  for (let i = 0; i < list.length; i++) {
    let j = i;
    while (j + 1 < list.length && list[j + 1] === list[j] + 1) j++;
    out.push(range(list[i], list[j]));
    i = j;
  }
  return out.join(', ');
};

const pageText = (verb, label, pages) => (verb ? `${verb} עמ׳ ${pages}${label ? ' ' + label : ''}` : label ? `${label} · עמ׳ ${pages}` : `ללמוד עמ׳ ${pages}`);

/**
 * Join fine portions into a few readable lines: "ללמוד עמ׳ 30–31" + "ללמוד עמ׳ 34" → "ללמוד עמ׳ 30–31, 34".
 * Anything else (a topic) stays as it is.
 */
export function summarize(pieces) {
  const out = [], by = {};
  for (const u of pieces) {
    if (!u.fine) { out.push(u); continue; }
    const key = `${u.fine}|${u.verb || ''}|${u.label || ''}`;
    if (!by[key]) { by[key] = { ...u, pg: [...(u.pg || [])], w: [...(u.w || [])], ex: u.ex && [...u.ex] }; out.push(by[key]); continue; }
    const m = by[key];
    if (u.fine === 'p') m.pg.push(...u.pg);
    if (u.fine === 'w') m.w.push(...u.w);
    if (u.fine === 'x') m.ex = [Math.min(m.ex[0], u.ex[0]), Math.max(m.ex[1], u.ex[1])];
  }
  return out.map(u => {
    if (u.fine === 'p') return { ...u, text: pageText(u.verb, u.label, pageList([...new Set(u.pg)].sort((a, b) => a - b))) };
    if (u.fine === 'w') return { ...u, text: `לקרוא ולהבין את המילים: ${u.w.map(w => w[0]).join(', ')}`, detail: u.w.map(w => `${w[0]} – ${w[1]}`).join(' · ') };
    if (u.fine === 'x') return { ...u, text: `לפתור תרגילים ${range(u.ex[0], u.ex[1])}${u.label ? ' · ' + u.label : ''}` };
    return u;
  });
}
/** How much material a test has, when it's countable: { pages, words, exercises } — or null for topics. */
export function measure(ev) {
  const work = testWork(ev);
  if (!work.every(u => u.fine)) return null;
  return {
    pages: work.reduce((s, u) => s + (u.pg?.length || 0), 0),
    words: work.reduce((s, u) => s + (u.w?.length || 0), 0),
    exercises: work.reduce((s, u) => s + (u.ex ? u.ex[1] - u.ex[0] + 1 : 0), 0),
  };
}

// What to study for a test, as sessions with concrete content.
function testWork(ev) {
  const units = [];
  // Topics the teacher listed: one session each.
  for (const it of ev.items || []) if (it.text) units.push({ text: it.text, group: it.group || '', detail: it.detail || '', links: it.links || [] });
  // Old events: plain topic lines.
  for (const tp of (ev.topics || []).map(x => (x.text || '').trim()).filter(Boolean)) units.push({ text: /^ל[א-ת]/.test(tp) ? tp : `לחזור על: ${tp}` });
  // Topics, when the teacher wrote them, are the plan (one task each).
  if (units.length) return units;
  // No topics: split what's there into small, even portions, never mixing two sections.
  const words = ev.words || [];
  const nw = Math.ceil(words.length / WORDS_PER);
  for (let i = 0; i < nw; i++) {
    const part = words.slice(Math.floor((i * words.length) / nw), Math.floor(((i + 1) * words.length) / nw));
    units.push({ fine: 'w', w: part, text: `לקרוא ולהבין את המילים: ${part.map(w => w[0]).join(', ')}`, detail: part.map(w => `${w[0]} – ${w[1]}`).join(' · ') });
  }
  for (const r of ev.pages || []) {
    let nums = r.list?.length ? [...r.list] : [];
    if (!nums.length && Number(r.from) > 0 && Number(r.to) >= Number(r.from)) for (let n = Number(r.from); n <= Number(r.to); n++) nums.push(n);
    if (!nums.length) continue;
    const parts = Math.ceil(nums.length / PAGES_PER);
    for (let i = 0; i < parts; i++) {
      const part = nums.slice(Math.floor((i * nums.length) / parts), Math.floor(((i + 1) * nums.length) / parts));
      const pages = pageList(part);
      const verb = r.list?.length ? (r.review ? 'לחזור על' : 'ללמוד') : '';
      units.push({ fine: 'p', pg: part, verb, label: r.label || '', text: pageText(verb, r.label || '', pages) });
    }
  }
  for (const r of ev.exercises || []) {
    const c = Number(r.count);
    const parts = Math.ceil(c / EX_PER);
    for (let i = 0; i < parts; i++) {
      const a = Math.floor((i * c) / parts) + 1, b = Math.floor(((i + 1) * c) / parts);
      units.push({ fine: 'x', ex: [a, b], label: r.label || '', text: `לפתור תרגילים ${range(a, b)}${r.label ? ' · ' + r.label : ''}` });
    }
  }
  // No material found: no tasks. The event page asks for the material instead.
  return units;
}

function readingWork(ev, grade) {
  const rate = READ_RATE[g(grade)];
  const units = [];
  (ev.pages || []).forEach(r => {
    const from = Number(r.from), to = Number(r.to);
    if (!(from > 0 && to >= from)) return;
    const pages = to - from + 1;
    const n = Math.max(1, Math.ceil(pages / rate));
    for (let i = 0; i < n; i++) {
      const a = from + Math.floor((i * pages) / n), b = from + Math.floor(((i + 1) * pages) / n) - 1;
      units.push({ text: `לקרוא${r.label ? ' את ' + r.label : ''} עמ׳ ${range(a, b)}` });
    }
  });
  if (!units.length) for (let i = 1; i <= 4; i++) units.push({ text: `רבע שעה של קריאה · חלק ${i} מתוך 4` });
  return units;
}

function chunkWork(ev) {
  // The teacher listed the parts (slides, chapters…): one part a day, as written.
  const parts = (ev.items || []).filter(it => it.text);
  if (parts.length) return parts.map(it => ({ text: it.text, detail: it.detail || '', links: it.links || [] }));
  const hours = ev.effort === 'C' ? Math.max(0.5, Number(ev.hours) || 1) : EFFORT_HOURS[ev.effort || 'M'];
  const n = Math.max(1, Math.round(hours * 4)); // every quarter-hour of the estimate is a work session; the final check comes on top
  const units = [];
  for (let i = 1; i <= n; i++) units.push({ text: `רבע שעה על ה${ev.type === 'presentation' ? 'פרזנטציה' : 'עבודה'} · חלק ${i} מתוך ${n}` });
  return units;
}

/** The study sessions of an event (without the final review), each with a stable key. */
export function buildUnits(ev, grade) {
  const u = ev.type === 'test' ? testWork(ev, grade) : ev.type === 'reading' ? readingWork(ev, grade) : chunkWork(ev);
  return u.map((x, i) => ({ ...x, key: String(i) }));
}

function reviewUnits(ev, grade) {
  if (ev.type === 'test') return [{ key: 'r1', text: 'חזרה כללית לקראת המבחן', detail: REVIEW[g(grade)] > 1 ? 'לעבור על כל הנושאים, ולפתור שאלה אחת מכל נושא.' : 'לעבור על כל הנושאים.', links: ev.links || [] }];
  if (ev.type === 'presentation') return [{ key: 'fin', text: 'חזרה על הפרזנטציה מול מישהו בבית' }];
  if (ev.type === 'project') return [{ key: 'fin', text: 'בדיקה אחרונה: הכל מוכן להגשה?' }];
  return [];
}

export function makeUnits(ev, grade) {
  // (Older events got a general "study the material" task; it's dropped now.)
  // Untouched time chunks of a project are rebuilt, so a changed rule (or estimate) applies to plans already made.
  const chunks = ev.units?.length && ev.units.every(u => /^רבע שעה על ה(?:עבודה|פרזנטציה) · חלק \d+ מתוך \d+$/.test(u.text));
  const work = (chunks || !ev.units ? buildUnits(ev, grade) : ev.units).filter(u => !(u.text === 'ללמוד ולחזור על החומר' && !u.items)).map((u, i) => ({ ...u, kind: 'work', seq: String(u.key ?? i), ord: i }));
  if (ev.type === 'test' && !work.length) return [];
  const rev = reviewUnits(ev, grade).map((u, j) => ({ ...u, kind: 'review', seq: u.key, ord: 1000 + j }));
  return [...work, ...rev];
}

// A test's material is studied in one "study unit" a day: its pieces are grouped by day.
// A unit's seq lists its pieces ("d:0,1,2"), so checking it off marks all of them as done.
const pieceSeqs = seq => (String(seq).startsWith('d:') ? String(seq).slice(2).split(',') : [String(seq)]);

// Pick `n` slots out of `days`, preferring empty days, spreading evenly, respecting the daily cap.
function pickSlots(n, days, load, cap) {
  const chosen = [];
  const take = d => { chosen.push(d); load[d] = (load[d] || 0) + 1; };
  const pref = days.filter(d => !(load[d] > 0));
  if (n <= pref.length) {
    for (let i = 0; i < n; i++) take(pref[Math.floor((i * pref.length) / n)]);
  } else {
    pref.forEach(take);
    let left = n - pref.length, progress = true;
    // Fill the least-loaded days first, so a later deadline doesn't crowd days already busy with a nearer one.
    while (left > 0 && progress) {
      progress = false;
      const order = days.filter(d => (load[d] || 0) < cap).sort((a, b) => (load[a] || 0) - (load[b] || 0) || (a < b ? -1 : 1));
      for (const d of order) if (left > 0) { take(d); left--; progress = true; }
    }
    if (left > 0) {
      let i = 0;
      while (left > 0) { take(days[i++ % days.length]); left--; }
      chosen.overflow = true;
    }
  }
  return chosen.sort();
}

/**
 * Build the schedule for one kid across all their planned events.
 * Done tasks stay as they are; every undone task is placed again from `today`.
 * Returns { tasks, warnings } where warnings is { eventId: [text] }.
 */
export function schedule({ grade, blocked = [], events, tasks, today }) {
  const cap = DAILY_CAP[g(grade)];
  const isBlocked = new Set(blocked);
  const load = {};
  // Done tasks stay, unless their session was deleted from an upcoming plan.
  const keys = {};
  for (const e of events) keys[e.id] = new Set(makeUnits(e, grade).map(u => u.seq));
  const kept = tasks.filter(t => t.done && (t.date < today || !keys[t.eventId] || pieceSeqs(t.seq).every(x => keys[t.eventId].has(x))));
  kept.forEach(t => { if (t.date >= today) load[t.date] = (load[t.date] || 0) + 1; });
  const out = [...kept];
  const warnings = {};
  const warn = (id, text) => (warnings[id] ||= []).push(text);

  const planned = events.filter(e => e.planned && !e.closed && e.date > today).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  for (const ev of planned) {
    const doneSeq = new Set(kept.filter(t => t.eventId === ev.id).flatMap(t => pieceSeqs(t.seq)));
    const units = makeUnits(ev, grade).filter(u => !doneSeq.has(u.seq));
    const work = units.filter(u => u.kind === 'work');
    const rev = units.filter(u => u.kind === 'review');
    const free = d => d >= today && d < ev.date && !isBlocked.has(d);

    let reviewDay = null;
    if (rev.length) {
      for (let d = addDays(ev.date, -1); d >= today; d = addDays(d, -1)) if (free(d)) { reviewDay = d; break; }
      if (reviewDay && reviewDay !== addDays(ev.date, -1)) warn(ev.id, 'היום שלפני האירוע מסומן כחופשי, אז החזרה עברה ליום מוקדם יותר.');
    }
    const lastWork = reviewDay ? addDays(reviewDay, -1) : addDays(ev.date, -1);
    let days = [];
    for (let d = today; d <= lastWork; d = addDays(d, 1)) if (free(d)) days.push(d);

    const place = (u, date) => out.push({ id: `${ev.id}:${u.seq}`, kidId: ev.kidId, eventId: ev.id, seq: u.seq, ord: u.ord, kind: u.kind, text: u.text, group: u.group || '', detail: u.detail || '', links: u.links || [], items: u.items, date, done: false });

    if (!days.length && !reviewDay) {
      warn(ev.id, 'אין ימים פנויים לפני האירוע. כדאי לבטל יום חופשי, או להתחיל כבר היום.');
      days = [today];
    } else if (!days.length) {
      days = [reviewDay];
      if (work.length) warn(ev.id, 'נשאר מעט זמן, אז הלימוד והחזרה נמצאים באותו יום.');
    }
    if (reviewDay) rev.forEach(u => { place(u, reviewDay); load[reviewDay] = (load[reviewDay] || 0) + 1; });
    else rev.forEach(u => work.push(u));

    if (ev.type === 'test') {
      // Group the pieces into one study unit a day, over the last two weeks before the test.
      const pieces = work.filter(u => u.kind === 'work');
      const extra = work.filter(u => u.kind !== 'work');
      const win = days; // from today: the nearest test still gets the free days first
      // Countable material (pages, words, exercises) is spread over all the days left; topics go a few a day.
      const fine = pieces.length && pieces.every(u => u.fine);
      // One piece (a topic, ~2 pages, a few words) per 15-minute unit; more than one unit a day only when the days run out.
      const n = Math.min(win.length * cap, pieces.length);
      const doneUnits = kept.filter(t => t.eventId === ev.id && t.kind === 'work').length;
      const total = doneUnits + n;
      const slots = n ? pickSlots(n, win, load, cap) : [];
      for (let i = 0; i < n; i++) {
        const group = pieces.slice(Math.floor((i * pieces.length) / n), Math.floor(((i + 1) * pieces.length) / n));
        place({
          seq: 'd:' + group.map(u => u.seq).join(','), ord: i, kind: 'work',
          text: total > 1 ? `יחידת לימוד ${doneUnits + i + 1} מתוך ${total}` : 'יחידת לימוד',
          items: summarize(group).map(u => ({ text: u.text, group: u.group || '', detail: u.detail || '', links: u.links || [] })),
        }, slots[i]);
      }
      extra.forEach(u => place(u, win[win.length - 1] || days[days.length - 1]));
      if (slots.overflow) warn(ev.id, 'התכנית צפופה: יש ימים עם יותר משימות מהרגיל. כדאי להתחיל מוקדם או לוותר על יום חופשי.');
      continue;
    }
    const slots = pickSlots(work.length, days, load, cap);
    work.forEach((u, i) => place(u, slots[i]));
    if (slots.overflow) warn(ev.id, 'התכנית צפופה: יש ימים עם יותר משימות מהרגיל. כדאי להתחיל מוקדם או לוותר על יום חופשי.');
  }
  return { tasks: out, warnings };
}

// Should we warn when a kid marks `date` as a day off?
export function dayOffWarnings({ grade, blocked, events, tasks, today, date }) {
  const msgs = [];
  for (const ev of events) {
    if (ev.date <= date) continue;
    const gap = Math.round((new Date(ev.date) - new Date(date)) / 864e5);
    if (gap <= 2) msgs.push(`${ev.title} ${gap === 1 ? 'למחרת' : 'יומיים אחרי'}. זה ממש קרוב!`);
  }
  const before = schedule({ grade, blocked, events, tasks, today }).warnings;
  const after = schedule({ grade, blocked: [...blocked, date], events, tasks, today }).warnings;
  for (const ev of events) {
    const b = (before[ev.id] || []).length, a = (after[ev.id] || []).length;
    if (a > b && !msgs.some(m => m.startsWith(ev.title))) msgs.push(`ההכנה ל${ev.title} תהיה צפופה יותר.`);
  }
  return msgs;
}
