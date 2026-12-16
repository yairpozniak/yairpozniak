// Study-plan engine. Pure functions: no DOM, no storage.
// Unit of time = one 15-minute session.
import { addDays } from './dates.js';

// Sessions per day, by grade (3 = ג׳ ... 6 = ו׳)
export const DAILY_CAP = { 3: 1, 4: 2, 5: 2, 6: 4 };
// How much fits in one session for a test: pages to study / exercises to solve
const TEST_RATE = { 3: { p: 2, e: 3 }, 4: { p: 3, e: 4 }, 5: { p: 3, e: 5 }, 6: { p: 4, e: 6 } };
// Pages of reading per session
const READ_RATE = { 3: 4, 4: 6, 5: 8, 6: 10 };
// Review sessions on the day before a test
const REVIEW = { 3: 1, 4: 1, 5: 2, 6: 2 };
export const EFFORT_HOURS = { S: 1, M: 2, L: 4 };

const g = grade => (grade >= 3 && grade <= 6 ? grade : 4);
// Wrapped in LTR isolates so '40–43' isn't flipped to '43–40' inside Hebrew text.
const range = (a, b) => (a === b ? `${a}` : `\u2066${a}–${b}\u2069`);

// Break a test's material into sessions with concrete content.
function testUnits(ev, grade) {
  const rate = TEST_RATE[g(grade)];
  const atoms = [];
  (ev.pages || []).forEach((r, ri) => {
    const from = Number(r.from), to = Number(r.to);
    if (from > 0 && to >= from) for (let p = from; p <= to; p++) atoms.push({ k: 'p', r: ri, n: p, w: 1 / rate.p });
  });
  (ev.exercises || []).forEach((r, ri) => {
    const c = Number(r.count);
    for (let i = 1; i <= c; i++) atoms.push({ k: 'e', r: ri, n: i, w: 1 / rate.e });
  });
  const units = [];
  // Topics the teacher listed ("לתרגל כתיבת משפטים", "דקדוק"): one session each.
  for (const tp of (ev.topics || []).map(x => (x.text || '').trim()).filter(Boolean)) {
    units.push({ kind: 'work', text: /^ל[א-ת]/.test(tp) ? tp : `לחזור על: ${tp}` });
  }
  const total = atoms.reduce((s, a) => s + a.w, 0);
  if (!atoms.length && units.length) { /* topics only */ } else if (!atoms.length) {
    for (let i = 1; i <= 3; i++) units.push({ kind: 'work', text: `לימוד וחזרה על החומר · חלק ${i} מתוך 3` });
  } else {
    const n = Math.max(1, Math.ceil(total - 1e-9));
    const target = total / n;
    let acc = 0, cur = [];
    const sessions = [];
    for (const a of atoms) {
      cur.push(a); acc += a.w;
      if (acc >= target * (sessions.length + 1) - 1e-9 && sessions.length < n - 1) { sessions.push(cur); cur = []; }
    }
    if (cur.length) sessions.push(cur);
    for (const s of sessions) {
      const parts = [];
      let i = 0;
      while (i < s.length) {
        let j = i;
        while (j + 1 < s.length && s[j + 1].k === s[i].k && s[j + 1].r === s[i].r) j++;
        const first = s[i], last = s[j];
        if (first.k === 'p') {
          const label = ev.pages[first.r].label;
          parts.push(`${label ? label + ' · ' : ''}לקרוא וללמוד עמ׳ ${range(first.n, last.n)}`);
        } else {
          const label = ev.exercises[first.r].label;
          parts.push(`לפתור תרגילים ${range(first.n, last.n)}${label ? ' · ' + label : ''}`);
        }
        i = j + 1;
      }
      units.push({ kind: 'work', text: parts.join(' + ') });
    }
  }
  const r = REVIEW[g(grade)];
  units.push({ kind: 'review', text: 'חזרה כללית לקראת המבחן' });
  if (r > 1) units.push({ kind: 'review', text: 'עוד סבב חזרה: לפתור שאלה מכל נושא' });
  return units;
}

function readingUnits(ev, grade) {
  const rate = READ_RATE[g(grade)];
  const units = [];
  (ev.pages || []).forEach(r => {
    const from = Number(r.from), to = Number(r.to);
    if (!(from > 0 && to >= from)) return;
    const pages = to - from + 1;
    const n = Math.max(1, Math.ceil(pages / rate));
    for (let i = 0; i < n; i++) {
      const a = from + Math.floor((i * pages) / n), b = from + Math.floor(((i + 1) * pages) / n) - 1;
      units.push({ kind: 'work', text: `לקרוא${r.label ? ' את ' + r.label : ''} עמ׳ ${range(a, b)}` });
    }
  });
  if (!units.length) for (let i = 1; i <= 4; i++) units.push({ kind: 'work', text: `רבע שעה של קריאה · חלק ${i} מתוך 4` });
  return units;
}

function chunkUnits(ev, final) {
  const hours = ev.effort === 'C' ? Math.max(0.5, Number(ev.hours) || 1) : EFFORT_HOURS[ev.effort || 'M'];
  const n = Math.max(1, Math.round(hours * 4) - 1);
  const units = [];
  for (let i = 1; i <= n; i++) units.push({ kind: 'work', text: `רבע שעה על ה${ev.type === 'presentation' ? 'פרזנטציה' : 'עבודה'} · חלק ${i} מתוך ${n}` });
  units.push({ kind: 'review', text: final });
  return units;
}

export function makeUnits(ev, grade) {
  let u;
  if (ev.type === 'test') u = testUnits(ev, grade);
  else if (ev.type === 'reading') u = readingUnits(ev, grade);
  else if (ev.type === 'presentation') u = chunkUnits(ev, 'חזרה על הפרזנטציה מול מישהו בבית');
  else u = chunkUnits(ev, 'בדיקה אחרונה: הכל מוכן להגשה?');
  return u.map((x, i) => ({ ...x, seq: i }));
}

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
  const kept = tasks.filter(t => t.done);
  kept.forEach(t => { if (t.date >= today) load[t.date] = (load[t.date] || 0) + 1; });
  const out = [...kept];
  const warnings = {};
  const warn = (id, text) => (warnings[id] ||= []).push(text);

  const planned = events.filter(e => e.planned && e.date > today).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  for (const ev of planned) {
    const doneSeq = new Set(kept.filter(t => t.eventId === ev.id).map(t => t.seq));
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

    const place = (u, date) => out.push({ id: `${ev.id}:${u.seq}`, kidId: ev.kidId, eventId: ev.id, seq: u.seq, kind: u.kind, text: u.text, date, done: false });

    if (!days.length && !reviewDay) {
      warn(ev.id, 'אין ימים פנויים לפני האירוע. כדאי לבטל יום חופשי, או להתחיל כבר היום.');
      days = [today];
    } else if (!days.length) {
      days = [reviewDay];
      if (work.length) warn(ev.id, 'נשאר מעט זמן, אז הלימוד והחזרה נמצאים באותו יום.');
    }
    if (reviewDay) rev.forEach(u => { place(u, reviewDay); load[reviewDay] = (load[reviewDay] || 0) + 1; });
    else rev.forEach(u => work.push(u));

    const slots = pickSlots(work.length, days, load, cap);
    work.forEach((u, i) => place(u, slots[i]));
    if (slots.overflow) warn(ev.id, 'התכנית צפופה: יש ימים עם יותר רבעי שעה מהרגיל. כדאי להתחיל מוקדם או לוותר על יום חופשי.');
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
