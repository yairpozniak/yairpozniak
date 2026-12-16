import * as D from './dates.js';
import { hebDate, hebDay, holidaysOn } from './holidays.js';
import { schedule, makeUnits, dayOffWarnings, DAILY_CAP } from './planner.js';
import { load, save, reset, uid, newFamilyCode, putFile, getFile, delFile, shrinkImage } from './store.js';
import { icon, LOGO, MASCOT } from './icons.js';
import { parseMessage } from './parse.js';
const APP_VERSION = '0.4.0';
import { APP_NAME, TYPES, SUBJECTS, extraColor, THEMES, GRADES, CHEERS, DONE_CHEERS, pick } from './content.js';

const S = load();
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inFrame = (() => { try { return window.self !== window.top; } catch { return true; } })();

let view = { name: 'home', p: {} };
let depth = 0;           // how many screens we pushed, for the back button
let viewKid = null;      // parent: which kid is shown
let draft = null;        // onboarding / event form scratch
let cheer = '';

// ---------- data helpers ----------
const isParent = () => S.me?.role === 'parent';
function kid() {
  if (S.me?.role === 'kid') return S.kids[S.me.kidId];
  return S.kids[viewKid] || Object.values(S.kids)[0] || null;
}
const G = (m, f) => (kid()?.gender === 'f' ? f : m);
const kidEvents = k => Object.values(S.events).filter(e => e.kidId === k.id).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
const kidTasks = k => Object.values(S.tasks).filter(t => t.kidId === k.id);
const subjects = k => [...SUBJECTS, ...(k?.subjects || []).map((s, i) => [s, extraColor(i)])];
const subjectColor = (k, name) => (subjects(k).find(s => s[0] === name) || [, '#6f7a8e'])[1];

function replan(k) {
  const res = schedule({ grade: k.grade, blocked: k.blocked || [], events: kidEvents(k), tasks: kidTasks(k), today: D.today() });
  for (const t of kidTasks(k)) delete S.tasks[t.id];
  for (const t of res.tasks) S.tasks[t.id] = t;
  for (const e of kidEvents(k)) e.warnings = res.warnings[e.id] || [];
  save();
  return res;
}

function streak(k) {
  const byDay = {};
  for (const t of kidTasks(k)) (byDay[t.date] ||= []).push(t);
  let n = 0, d = D.today();
  const todays = byDay[d];
  if (todays && todays.every(t => t.done)) n++;
  for (let i = 0; i < 400; i++) {
    d = D.addDays(d, -1);
    const list = byDay[d];
    if (!list) continue;
    if (list.every(t => t.done)) n++; else break;
  }
  return n;
}

function missed(k) {
  const t0 = D.today();
  return kidTasks(k).filter(t => !t.done && t.date < t0 && (S.events[t.eventId]?.date || '') > t0);
}

// ---------- theme ----------
function applyTheme() {
  const th = THEMES[kid()?.theme] || THEMES.teal;
  const r = document.documentElement.style;
  r.setProperty('--c', th.c);
  r.setProperty('--soft', th.soft);
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', th.c);
}

// ---------- navigation ----------
function go(name, p = {}, replace = false) {
  view = { name, p };
  try { history[replace ? 'replaceState' : 'pushState']({ name, p }, ''); if (!replace) depth++; } catch { /* sandboxed */ }
  cheer = pick(CHEERS, kid()?.gender);
  render();
  window.scrollTo(0, 0);
}
window.addEventListener('popstate', e => {
  closeSheet();
  depth = Math.max(0, depth - 1);
  if (e.state?.name) { view = e.state; cheer = pick(CHEERS, kid()?.gender); render(); }
});

const TAB_VIEWS = ['home', 'calendar', 'settings'];
function render() {
  applyTheme();
  const screens = { welcome, onbKid, onbParent, home, calendar, eventForm, eventPage, settings };
  if (!S.me && !['welcome', 'onbKid', 'onbParent'].includes(view.name)) view = { name: 'welcome', p: {} };
  $('#view').innerHTML = screens[view.name](view.p);
  $('#view').dataset.view = view.name;
  const tabs = $('#tabs');
  tabs.hidden = !TAB_VIEWS.includes(view.name);
  tabs.innerHTML = [
    ['home', 'home', 'מה לפנינו'],
    ['calendar', 'calendar', 'לוח שנה'],
    isParent() || !kid() ? null : ['add', 'plus', 'הוסף אירוע'],
    ['settings', 'gear', 'הגדרות'],
  ].filter(Boolean).map(([v, ic, label]) => `<button data-act="tab" data-v="${v}" class="${v === 'add' ? 'tab-add' : ''}" aria-current="${view.name === v}">${icon(ic)}<span>${label}</span></button>`).join('');
  afterRender();
}

function afterRender() {
  document.querySelectorAll('[data-file]').forEach(async el => {
    const b = await getFile(el.dataset.file);
    if (b && el.tagName === 'IMG') el.src = URL.createObjectURL(b);
  });
}

// ---------- shared bits ----------
const cheerLine = () => `<p class="cheer">${icon('sparkle')}<span>${esc(cheer)}</span></p>`;
const chip = (act, k, v, label, on, extra = '') => `<button type="button" class="chip" data-act="${act}" data-k="${k}" data-v="${esc(v)}" aria-pressed="${!!on}" ${extra}>${label}</button>`;

function taskRow(t, showEvent = true) {
  const ev = S.events[t.eventId];
  const k = kid();
  const col = ev ? subjectColor(k, ev.subject) : '#888';
  return `<label class="task ${t.done ? 'done' : ''} ${t.kind === 'review' ? 'review' : ''}">
    <input type="checkbox" data-act="toggle" data-id="${esc(t.id)}" ${t.done ? 'checked' : ''} ${isParent() ? 'disabled' : ''}>
    <span class="box">${icon('check')}</span>
    <span class="t-body"><span class="t-text">${esc(t.text)}</span>
    ${showEvent && ev ? `<span class="t-ev"><i style="background:${col}"></i>${esc(ev.title)} · ${D.relDays(ev.date)}</span>` : ''}</span>
  </label>`;
}

function eventCard(e) {
  const k = kid();
  const col = subjectColor(k, e.subject);
  const ts = kidTasks(k).filter(t => t.eventId === e.id);
  const done = ts.filter(t => t.done).length;
  const d = D.parse(e.date);
  return `<button class="ev" data-act="open-ev" data-id="${esc(e.id)}" style="--s:${col}">
    <span class="ev-date"><b>${d.getDate()}</b><small>${D.DAYS_SHORT[d.getDay()]}</small></span>
    <span class="ev-body">
      <span class="ev-title">${esc(e.title)}</span>
      <span class="ev-meta">${icon(TYPES[e.type].icon)} ${TYPES[e.type].label} · ${esc(e.subject)} · <b>${D.relDays(e.date)}</b></span>
      ${e.planned && ts.length ? `<span class="bar"><i style="width:${Math.round((done / ts.length) * 100)}%"></i></span>` : e.date > D.today() && !isParent() ? `<span class="ev-hint">עוד אין תכנית לימוד</span>` : ''}
    </span>
  </button>`;
}

// ---------- onboarding ----------
function welcome() {
  const profiles = [...Object.values(S.kids).map(k => ({ role: 'kid', id: k.id, name: k.name })), ...S.parents.map(p => ({ role: 'parent', id: p.id, name: p.name }))];
  return `<section class="onb">
    ${LOGO}
    <h1>ברוכים הבאים!</h1>
    <p class="lead">מבחנים, עבודות וקריאה, מתוכננים צעד אחרי צעד.</p>
    <div class="onb-actions">
      <button class="btn big" data-act="go" data-v="onbKid">אני תלמיד או תלמידה</button>
      <button class="btn big ghost" data-act="go" data-v="onbParent">אני הורה</button>
    </div>
    ${profiles.length ? `<div class="profiles"><h2>כבר נרשמת במכשיר הזה?</h2>${profiles.map(p => `<button class="chip" data-act="switch" data-role="${p.role}" data-id="${esc(p.id)}">${icon('user')} ${esc(p.name)}${p.role === 'parent' ? ' (הורה)' : ''}</button>`).join('')}</div>` : ''}
  </section>`;
}

function onbKid() {
  draft ||= { gender: 'm', grade: 4, theme: 'teal' };
  return `<section class="onb form">
    ${LOGO}
    <h1>נעים להכיר!</h1>
    <label class="fld"><span>איך קוראים לך?</span><input id="f-name" autocomplete="given-name" maxlength="20" placeholder="השם שלך"></label>
    <div class="fld"><span>אני</span><div class="chips">${chip('dpick', 'gender', 'm', 'בן', draft.gender === 'm')}${chip('dpick', 'gender', 'f', 'בת', draft.gender === 'f')}</div></div>
    <div class="fld"><span>באיזו כיתה?</span><div class="chips">${GRADES.map(([g, l]) => chip('dpick', 'grade', g, `כיתה ${l}`, draft.grade === g)).join('')}</div></div>
    <div class="fld"><span>הצבע שלי</span><div class="chips">${Object.entries(THEMES).map(([k, t]) => chip('dpick', 'theme', k, `<i class="sw" style="background:${t.c}"></i>${t.name}`, draft.theme === k)).join('')}</div></div>
    ${S.familyCode ? `<p class="note">${icon('user')} מצטרפים למשפחה במכשיר הזה (קוד ${esc(S.familyCode)})</p>` :
      `<label class="fld"><span>קוד משפחה (רק אם כבר יש לכם)</span><input id="f-code" inputmode="numeric" maxlength="6" placeholder="6 ספרות"></label>`}
    <button class="btn big" data-act="onb-kid-save">יאללה, מתחילים!</button>
    <button class="btn link" data-act="go" data-v="welcome">חזרה</button>
  </section>`;
}

function onbParent() {
  return `<section class="onb form">
    ${LOGO}
    <h1>שלום להורים!</h1>
    <p class="lead">כאן רואים את התכניות של הילדים. מי שמנהל אותן זה הם.</p>
    <label class="fld"><span>השם שלך</span><input id="f-name" maxlength="20" placeholder="למשל: אבא, אמא, יעל"></label>
    <label class="fld"><span>קוד המשפחה</span><input id="f-code" inputmode="numeric" maxlength="6" placeholder="הקוד מופיע בהגדרות אצל הילד" value="${esc(S.familyCode || '')}"></label>
    <button class="btn big" data-act="onb-parent-save">כניסה</button>
    <button class="btn link" data-act="go" data-v="welcome">חזרה</button>
  </section>`;
}

// ---------- home ----------
function kidSwitcher(inHead) {
  const kids = Object.values(S.kids);
  if (!isParent() || (inHead && !kids.length) || (!inHead && kids.length)) return '';
  if (!kids.length) return `<div class="card empty"><p>עוד אין ילדים במשפחה. כשילד יירשם עם קוד המשפחה <b>${esc(S.familyCode || '')}</b>, הוא יופיע כאן.</p></div>`;
  return `<div class="chips kid-switch">${kids.map(k => chip('kid', 'kid', k.id, esc(k.name), k.id === kid()?.id)).join('')}</div>`;
}

function home() {
  const k = kid();
  const t0 = D.today();
  if (!k) return `<header class="top"><h1>מה לפנינו?</h1>${cheerLine()}</header><div class="wrap">${kidSwitcher(false)}</div>`;
  const evs = kidEvents(k);
  const upcoming = evs.filter(e => e.date >= t0);
  const past = evs.filter(e => e.date < t0).reverse();
  const todays = kidTasks(k).filter(t => t.date === t0).sort((a, b) => a.seq - b.seq);
  const miss = missed(k);
  const st = streak(k);
  const doneToday = todays.filter(t => t.done).length;
  const off = (k.blocked || []).includes(t0);

  const months = {};
  upcoming.forEach(e => (months[e.date.slice(0, 7)] ||= []).push(e));

  return `<header class="top">
      <div class="top-row"><h1>מה לפנינו?</h1>${st ? `<span class="streak" title="ימים ברצף">${icon('flame')}<b>${st}</b> ${st === 1 ? 'יום' : 'ימים'} ברצף</span>` : ''}</div>
      ${cheerLine()}${kidSwitcher(true)}
    </header>
    <div class="wrap">
      ${kidSwitcher(false)}
      <section class="card today">
        <div class="today-head"><div><h2>${isParent() ? `היום של ${esc(k.name)}` : 'היום שלי'}</h2><p class="sub">${D.fmtLong(t0)} · ${hebDate(t0)}</p></div>
        ${todays.length ? `<span class="ring" style="--p:${Math.round((doneToday / todays.length) * 100)}"><b>${doneToday}/${todays.length}</b></span>` : ''}</div>
        ${todays.length ? todays.map(t => taskRow(t)).join('') :
          `<p class="rest">${off ? 'היום מסומן כיום חופשי. תהנו!' : upcoming.some(e => e.planned) ? 'אין משימות להיום. זמן לנוח!' : isParent() ? 'אין משימות להיום.' : 'אין משימות להיום. כשתבנה תכנית לימוד, המשימות יופיעו כאן.'}</p>`}
      </section>
      ${miss.length ? `<section class="card missed">
        <h2>${icon('warn')} ${miss.length === 1 ? 'משימה אחת מחכה' : `${miss.length} משימות מחכות`} מהימים הקודמים</h2>
        ${!isParent() && S.dismissedMissed !== t0 ? `<p>לא הספקת? זה קורה! לפרוס את מה שנשאר על הימים הבאים?</p>
        <div class="row"><button class="btn" data-act="respread">כן, תפרוס מחדש</button><button class="btn ghost" data-act="keep-missed">אשלים בעצמי</button></div>` : ''}
        ${miss.map(t => taskRow(t)).join('')}
      </section>` : ''}
      ${Object.keys(months).length ? Object.entries(months).map(([m, list]) => {
        const [y, mm] = m.split('-').map(Number);
        return `<section class="month"><h2>${D.MONTHS[mm - 1]} ${y !== new Date().getFullYear() ? y : ''}</h2>${list.map(eventCard).join('')}</section>`;
      }).join('') : `<section class="card empty">
        ${MASCOT('m-empty')}
        <h2>עוד אין אירועים</h2>
        <p>${isParent() ? 'כשהילד יוסיף מבחן, עבודה או ספר לקריאה, הם יופיעו כאן.' : 'יש מבחן, עבודה או ספר לקרוא? מוסיפים אותם, ואני אעזור לך לחלק את הלימוד.'}</p>
        ${isParent() ? '' : `<button class="btn" data-act="tab" data-v="add">${icon('plus')} הוסף אירוע</button>`}
      </section>`}
      ${past.length ? `<details class="past"><summary>אירועים שעברו (${past.length})</summary>${past.map(eventCard).join('')}</details>` : ''}
    </div>`;
}

// ---------- calendar ----------
function calendar(p) {
  const k = kid();
  const t0 = D.today();
  const ym = p.m || t0.slice(0, 7);
  const [y, m] = ym.split('-').map(Number);
  const first = `${ym}-01`;
  const start = D.addDays(first, -D.weekday(first));
  const lastDay = new Date(y, m, 0).getDate();
  const last = `${ym}-${D.pad(lastDay)}`;
  const end = D.addDays(last, 6 - D.weekday(last));
  const evs = k ? kidEvents(k) : [];
  const tasks = k ? kidTasks(k) : [];
  const blocked = new Set(k?.blocked || []);
  const prev = new Date(y, m - 2, 1), next = new Date(y, m, 1);
  const ymOf = d => `${d.getFullYear()}-${D.pad(d.getMonth() + 1)}`;
  let cells = '';
  for (let d = start; d <= end; d = D.addDays(d, 1)) {
    const out = !d.startsWith(ym);
    const hs = holidaysOn(d);
    const dayEvs = evs.filter(e => e.date === d);
    const dayTasks = tasks.filter(t => t.date === d);
    const left = dayTasks.filter(t => !t.done).length;
    cells += `<button class="cell ${out ? 'out' : ''} ${d === t0 ? 'is-today' : ''} ${blocked.has(d) ? 'off' : ''} ${hs.some(h => h.off) ? 'hol' : ''}" data-act="day" data-d="${d}">
      <span class="cn"><b>${D.parse(d).getDate()}</b><small>${hebDay(d)}</small></span>
      ${hs.length ? `<span class="hn">${esc(hs[0].name)}</span>` : ''}
      ${dayEvs.map(e => `<span class="ce" style="--s:${subjectColor(k, e.subject)}">${esc(e.title)}</span>`).join('')}
      ${dayTasks.length ? `<span class="td ${left ? '' : 'all'}">${left ? `${dayTasks.length - left}/${dayTasks.length}` : icon('check')}</span>` : ''}
    </button>`;
  }
  return `<header class="top">
      <div class="top-row"><h1>לוח שנה</h1><button class="icon-btn" data-act="print" aria-label="הדפסה">${icon('print')}<span>הדפסה</span></button></div>
      ${cheerLine()}${kidSwitcher(true)}
    </header>
    <div class="wrap cal-wrap">
      ${kidSwitcher(false)}
      <div class="cal-head">
        <button class="icon-btn" data-act="month" data-v="${ymOf(prev)}" aria-label="החודש הקודם">${icon('right')}</button>
        <h2><span class="print-only">${esc(k?.name || '')} · </span>${D.MONTHS[m - 1]} ${y}</h2>
        <button class="icon-btn" data-act="month" data-v="${ymOf(next)}" aria-label="החודש הבא">${icon('left')}</button>
      </div>
      ${ym !== t0.slice(0, 7) ? `<button class="btn link center" data-act="month" data-v="${t0.slice(0, 7)}">חזרה להיום</button>` : ''}
      <div class="cal">
        ${D.DAYS.map(n => `<span class="dow">${n}</span>`).join('')}
        ${cells}
      </div>
      <p class="legend"><span><i class="lg-off"></i>יום חופשי שלי</span><span><i class="lg-hol"></i>חג או חופשה</span><span>הקישו על יום כדי לראות פרטים</span></p>
    </div>`;
}

function daySheet(d) {
  const k = kid();
  const evs = kidEvents(k).filter(e => e.date === d);
  const tasks = kidTasks(k).filter(t => t.date === d);
  const hs = holidaysOn(d);
  const off = (k.blocked || []).includes(d);
  const past = d < D.today();
  openSheet(`<h2>${D.fmtLong(d)}</h2><p class="sub">${hebDate(d)}${hs.length ? ' · ' + hs.map(h => esc(h.name)).join(', ') : ''}</p>
    ${evs.map(eventCard).join('')}
    ${tasks.length ? `<h3>משימות</h3>${tasks.map(t => taskRow(t)).join('')}` : evs.length ? '' : `<p class="rest">${off ? 'יום חופשי.' : 'אין משימות ביום הזה.'}</p>`}
    ${!isParent() && !past ? `<button class="btn ${off ? '' : 'ghost'} wide" data-act="toggle-off" data-d="${d}">${off ? 'ביטול יום חופשי' : `${icon('moon')} ביום הזה אני לא ${G('לומד', 'לומדת')}`}</button>` : ''}
    ${!isParent() && !past && !evs.length ? `<button class="btn link wide" data-act="add-on" data-d="${d}">${icon('plus')} הוסף אירוע ביום הזה</button>` : ''}`);
}

// ---------- event form ----------
const newEvent = date => ({ type: 'test', subject: 'מתמטיקה', title: '', date: date || D.addDays(D.today(), 7), pages: [{ label: '', from: '', to: '' }], exercises: [], effort: 'M', hours: '', links: [], files: [], notes: '', message: '', topics: [] });

function eventForm(p) {
  const k = kid();
  if (!draft || draft._for !== (p.id || 'new')) {
    draft = p.id ? structuredClone(S.events[p.id]) : newEvent(p.date);
    draft._for = p.id || 'new';
  }
  const e = draft;
  const subs = subjects(k);
  const pageRows = (e.pages || []).map((r, i) => `<div class="mrow">
      <input data-f="pages.${i}.label" value="${esc(r.label)}" placeholder="${e.type === 'reading' ? 'שם הספר' : 'איזה ספר / נושא'}">
      <label class="mini"><small>מעמוד</small><input data-f="pages.${i}.from" value="${esc(r.from)}" inputmode="numeric" class="num"></label>
      <label class="mini"><small>עד עמוד</small><input data-f="pages.${i}.to" value="${esc(r.to)}" inputmode="numeric" class="num"></label>
      <button type="button" class="icon-btn" data-act="frm-del" data-k="pages" data-v="${i}" aria-label="מחיקה">${icon('x')}</button></div>`).join('');
  const exRows = (e.exercises || []).map((r, i) => `<div class="mrow">
      <input data-f="exercises.${i}.label" value="${esc(r.label)}" placeholder="איפה? למשל: חוברת עמ׳ 20">
      <label class="mini"><small>כמה תרגילים</small><input data-f="exercises.${i}.count" value="${esc(r.count)}" inputmode="numeric" class="num"></label>
      <button type="button" class="icon-btn" data-act="frm-del" data-k="exercises" data-v="${i}" aria-label="מחיקה">${icon('x')}</button></div>`).join('');
  const linkRows = (e.links || []).map((r, i) => `<div class="mrow">
      <input data-f="links.${i}.url" value="${esc(r.url)}" inputmode="url" dir="ltr" placeholder="https://...">
      <input data-f="links.${i}.label" value="${esc(r.label)}" placeholder="מה זה? (לא חובה)">
      <button type="button" class="icon-btn" data-act="frm-del" data-k="links" data-v="${i}" aria-label="מחיקה">${icon('x')}</button></div>`).join('');
  const fileItems = (e.files || []).map((f, i) => `<div class="file">
      ${f.mime.startsWith('image/') ? `<img data-file="${esc(f.id)}" alt="">` : `<span class="fi">${icon('file')}</span>`}
      <span>${esc(f.name)}</span>
      <button type="button" class="icon-btn" data-act="frm-del" data-k="files" data-v="${i}" aria-label="מחיקה">${icon('x')}</button></div>`).join('');
  const isChunk = e.type === 'project' || e.type === 'presentation';
  return `<header class="top slim"><div class="top-row">
      <button class="icon-btn" data-act="back" aria-label="חזרה">${icon('back')}</button>
      <h1>${p.id ? 'עריכת אירוע' : 'אירוע חדש'}</h1><span></span></div></header>
    <form class="wrap form" id="ev-form" onsubmit="return false">
      <section class="drop" id="drop">
        <h2>${icon('clip')} מה המורה שלחה?</h2>
        <p class="sub">מדביקים כאן את ההודעה מהוואטסאפ או מ-Webtop, צילום מסך, או מעלים קובץ.</p>
        <textarea id="f-msg" data-f="message" rows="4" placeholder="לחיצה ארוכה כאן ← הדבק">${esc(e.message || '')}</textarea>
        <div class="drop-btns">
          <button type="button" class="btn ghost" data-act="paste">${icon('file')} הדבקה</button>
          <label class="btn ghost file-pick">${icon('camera')} צילום או קובץ<input type="file" id="f-files" accept="image/*,application/pdf,.doc,.docx" multiple hidden></label>
        </div>
        ${fileItems ? `<div class="files">${fileItems}</div>` : ''}
        <div id="suggest">${suggestHTML()}</div>
      </section>
      <h2 class="form-h">פרטי האירוע</h2>
      <div class="fld"><span>מה זה?</span><div class="chips">${Object.entries(TYPES).map(([t, x]) => chip('fpick', 'type', t, `${icon(x.icon)}${x.label}`, e.type === t)).join('')}</div></div>
      <div class="fld"><span>מקצוע</span><div class="chips">${subs.map(([s, c]) => chip('fpick', 'subject', s, `<i class="sw" style="background:${c}"></i>${esc(s)}`, e.subject === s)).join('')}
        <button type="button" class="chip add" data-act="add-subject">${icon('plus')} מקצוע</button></div></div>
      <label class="fld"><span>כותרת</span><input data-f="title" value="${esc(e.title)}" maxlength="60" placeholder="${esc(autoTitle(e))}"></label>
      <label class="fld"><span>${e.type === 'test' ? 'תאריך המבחן' : e.type === 'reading' ? 'עד מתי לקרוא?' : e.type === 'presentation' ? 'מתי מציגים?' : 'תאריך ההגשה'}</span><input type="date" data-f="date" value="${esc(e.date)}" min="${D.today()}"></label>
      ${e.type === 'test' ? `<fieldset class="fld"><legend>נושאים ומשימות</legend>
        <small class="hint">כל משימה הופכת לרבע שעה של לימוד.</small>
        ${(e.topics || []).map((r, i) => `<div class="mrow trow">
          <textarea data-f="topics.${i}.text" rows="2" placeholder="למשל: לתרגל כתיבת משפטים באנגלית">${esc(r.text)}</textarea>
          <button type="button" class="icon-btn" data-act="frm-del" data-k="topics" data-v="${i}" aria-label="מחיקה">${icon('x')}</button></div>`).join('')}
        <button type="button" class="btn link" data-act="frm-add" data-k="topics">${icon('plus')} הוסף משימה</button></fieldset>` : ''}
      ${e.type === 'test' || e.type === 'reading' ? `<fieldset class="fld"><legend>${e.type === 'reading' ? 'איזה ספר ואילו עמודים?' : 'עמודים ללמוד'}</legend>${pageRows}
        <button type="button" class="btn link" data-act="frm-add" data-k="pages">${icon('plus')} ${e.type === 'reading' ? 'עוד ספר' : 'עוד עמודים'}</button></fieldset>` : ''}
      ${e.type === 'test' ? `<fieldset class="fld"><legend>תרגילים לפתור</legend>${exRows}
        <button type="button" class="btn link" data-act="frm-add" data-k="exercises">${icon('plus')} הוסף תרגילים</button></fieldset>` : ''}
      ${isChunk ? `<div class="fld"><span>כמה זמן לדעתך ${e.type === 'presentation' ? 'תיקח ההכנה' : 'תיקח העבודה'}?</span>
        <div class="chips">${chip('fpick', 'effort', 'S', 'קצרה · שעה', e.effort === 'S')}${chip('fpick', 'effort', 'M', 'בינונית · שעתיים', e.effort === 'M')}${chip('fpick', 'effort', 'L', 'גדולה · 4 שעות', e.effort === 'L')}${chip('fpick', 'effort', 'C', 'אחר', e.effort === 'C')}</div>
        ${e.effort === 'C' ? `<label class="inline"><input data-f="hours" value="${esc(e.hours)}" inputmode="decimal" class="num"> שעות בסך הכל</label>` : ''}
        <small class="hint">אפשר לשנות את זה גם אחר כך, והתכנית תתעדכן.</small></div>` : ''}
      <fieldset class="fld"><legend>קישורים</legend>${linkRows}
        <button type="button" class="btn link" data-act="frm-add" data-k="links">${icon('link')} הוסף קישור</button></fieldset>
      <label class="fld"><span>הערות</span><textarea data-f="notes" rows="3" placeholder="מה המורה אמרה, מה חשוב לזכור...">${esc(e.notes)}</textarea></label>
      <button class="btn big" data-act="ev-save">${p.id ? 'שמירה' : 'שמור אירוע'}</button>
    </form>`;
}

function autoTitle(e) {
  if (e.type === 'reading') { const b = e.pages?.[0]?.label; return b ? `לקרוא את ${b}` : 'קריאת ספר'; }
  return `${TYPES[e.type].label} ב${e.subject}`;
}

let suggestion = null;
function suggestHTML() {
  const k = kid();
  const msg = draft?.message || '';
  suggestion = parseMessage(msg, D.today(), k?.subjects || []);
  if (!suggestion) return '';
  const g = suggestion;
  const parts = [
    g.type && TYPES[g.type].label,
    g.subject,
    g.date && `${D.DAYS[D.weekday(g.date)]} ${D.fmtShort(g.date)}`,
    g.pages && g.pages.filter(p => p.from).map(p => `עמ׳ <bdi dir="ltr">${p.from}${p.to !== p.from ? '–' + p.to : ''}</bdi>`).join(', '),
    g.pages && g.pages[0]?.label && `"${esc(g.pages[0].label)}"`,
    g.topics && `${g.topics.length} משימות הכנה`,
    g.exercises && `${g.exercises[0].count} תרגילים`,
    g.links && (g.links.length === 1 ? 'קישור' : `${g.links.length} קישורים`),
  ].filter(Boolean);
  return `<div class="suggest">${MASCOT('m-sug')}<div><p><b>מצאתי בהודעה:</b> ${parts.join(' · ')}</p>
    <button type="button" class="btn small" data-act="apply-suggest">${icon('sparkle')} למלא בשבילי</button></div></div>`;
}

async function addFiles(list) {
  collect();
  for (const f of list) {
    const id = uid();
    const isImg = (f.type || '').startsWith('image/');
    const blob = isImg ? await shrinkImage(f) : f;
    if (!isImg && blob.size > 15e6) { toast(`${f.name || 'הקובץ'} גדול מדי`); continue; }
    await putFile(id, blob);
    draft.files.push({ id, name: f.name || (isImg ? 'צילום מסך' : 'קובץ'), mime: isImg ? 'image/jpeg' : f.type || 'application/octet-stream', size: blob.size });
  }
  rerenderForm();
  toast(list.length === 1 ? 'הקובץ נוסף' : 'הקבצים נוספו');
}

function collect() {
  document.querySelectorAll('#ev-form [data-f]').forEach(el => {
    const path = el.dataset.f.split('.');
    let o = draft;
    for (let i = 0; i < path.length - 1; i++) o = o[path[i]];
    o[path.at(-1)] = el.value.trim();
  });
}

// ---------- event page ----------
const linkify = text => esc(text).replace(/https?:\/\/[^\s<>"']+/g, u => `<a href="${u}" target="_blank" rel="noopener" dir="ltr">${u}</a>`);
function eventPage(p) {
  const e = S.events[p.id];
  if (!e) return `<div class="wrap"><p>האירוע לא נמצא.</p><button class="btn" data-act="tab" data-v="home">למסך הבית</button></div>`;
  const k = kid();
  const col = subjectColor(k, e.subject);
  const tasks = kidTasks(k).filter(t => t.eventId === e.id).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.seq - b.seq));
  const done = tasks.filter(t => t.done).length;
  const upcoming = e.date > D.today();
  const byDate = {};
  tasks.forEach(t => (byDate[t.date] ||= []).push(t));
  const mats = [
    ...(e.topics || []).map(r => `<li>${icon('check')}<span>${esc(r.text)}</span></li>`),
    ...(e.pages || []).filter(r => r.from).map(r => `<li>${icon('reading')}<span>${r.label ? esc(r.label) + ' · ' : ''}עמ׳ <bdi dir="ltr">${esc(r.from)}${r.to && r.to !== r.from ? '–' + esc(r.to) : ''}</bdi></span></li>`),
    ...(e.exercises || []).filter(r => r.count).map(r => `<li>${icon('edit')}<span>${esc(r.count)} תרגילים${r.label ? ' · ' + esc(r.label) : ''}</span></li>`),
    ...(e.type === 'project' || e.type === 'presentation' ? [`<li>${icon('project')}<span>הערכת זמן: ${e.effort === 'C' ? esc(e.hours) + ' שעות' : { S: 'שעה', M: 'שעתיים', L: '4 שעות' }[e.effort]}</span></li>`] : []),
    ...(e.links || []).filter(l => l.url).map(l => `<li>${icon('link')}<a href="${esc(/^https?:/i.test(l.url) ? l.url : 'https://' + l.url)}" target="_blank" rel="noopener">${esc(l.label || l.url)}</a></li>`),
  ].join('');
  const files = (e.files || []).map(f => `<button class="file" data-act="open-file" data-id="${esc(f.id)}" data-mime="${esc(f.mime)}">
      ${f.mime.startsWith('image/') ? `<img data-file="${esc(f.id)}" alt="">` : `<span class="fi">${icon('file')}</span>`}<span>${esc(f.name)}</span></button>`).join('');
  const planText = {
    test: `אחלק את החומר לרבעי שעה על פני הימים שנשארו, ואשאיר את היום שלפני המבחן לחזרה.`,
    project: `אחלק את העבודה לרבעי שעה. אם יש מבחן קרוב יותר, הוא יקבל עדיפות. היום האחרון יוקדש לבדיקה שהכל מוכן.`,
    reading: `אחלק את העמודים למנות קטנות, כך שתסיים${G('', 'י')} בזמן בלי לחץ.`,
    presentation: `אחלק את ההכנה לרבעי שעה, ואשאיר את היום שלפני לחזרה מול מישהו בבית.`,
  }[e.type];
  return `<header class="top ev-top" style="--s:${col}"><div class="top-row">
      <button class="icon-btn" data-act="back" aria-label="חזרה">${icon('back')}</button>
      <span class="ev-type">${icon(TYPES[e.type].icon)} ${TYPES[e.type].label} · ${esc(e.subject)}</span>
      ${isParent() ? '<span></span>' : `<button class="icon-btn" data-act="edit-ev" data-id="${esc(e.id)}" aria-label="עריכה">${icon('edit')}</button>`}</div>
      <h1>${esc(e.title)}</h1>
      <p class="ev-when"><b>${D.relDays(e.date)}</b> · ${D.fmtLong(e.date)} · ${hebDate(e.date)}</p>
    </header>
    <div class="wrap">
      ${e.message || mats || files ? `<section class="card"><h2>חומרי לימוד</h2>
        ${e.message ? `<details class="msg-d" ${e.message.length < 220 ? 'open' : ''}><summary>${icon('clip')} ההודעה מהמורה</summary><blockquote class="msg">${linkify(e.message)}</blockquote></details>` : ''}
        ${files ? `<div class="files">${files}</div>` : ''}
        ${mats ? `<ul class="mats">${mats}</ul>` : ''}</section>` : ''}
      ${e.notes ? `<section class="card"><h2>הערות</h2><p class="notes">${esc(e.notes)}</p></section>` : ''}
      <section class="card plan">
        <h2>תכנית לימוד</h2>
        ${!e.planned ? (upcoming ? (isParent() ? `<p class="rest">עוד לא נבנתה תכנית.</p>` : `<p>${planText}</p>
          <button class="btn big wide" data-act="build" data-id="${esc(e.id)}">${icon('sparkle')} בנה לי תכנית לימוד</button>`) : `<p class="rest">האירוע כבר עבר.</p>`) : `
          <div class="plan-sum"><span class="bar big"><i style="width:${tasks.length ? Math.round((done / tasks.length) * 100) : 0}%"></i></span>
          <p><b>${done}</b> מתוך <b>${tasks.length}</b> רבעי שעה הושלמו</p></div>
          ${(e.warnings || []).map(w => `<p class="warn">${icon('warn')}<span>${esc(w)}</span></p>`).join('')}
          ${Object.entries(byDate).map(([d, list]) => `<div class="pday ${d === D.today() ? 'is-today' : ''} ${d < D.today() ? 'is-past' : ''}"><h3>${Math.abs(D.diffDays(D.today(), d)) <= 1 ? D.relDays(d) + ' · ' : ''}יום ${D.DAYS[D.weekday(d)]} ${D.fmtShort(d)}</h3>${list.map(t => taskRow(t, false)).join('')}</div>`).join('')}
          ${upcoming && !isParent() ? `<button class="btn ghost wide" data-act="build" data-id="${esc(e.id)}">סדר לי את התכנית מחדש</button>` : ''}`}
      </section>
      ${isParent() ? '' : `<button class="btn link danger wide" data-act="del-ev" data-id="${esc(e.id)}">${icon('trash')} מחיקת האירוע</button>`}
    </div>`;
}

// ---------- settings ----------
function settings() {
  const k = kid();
  const t0 = D.today();
  const offDays = (k?.blocked || []).filter(d => d >= t0).sort();
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const profiles = [...Object.values(S.kids).map(x => ({ role: 'kid', id: x.id, name: x.name })), ...S.parents.map(x => ({ role: 'parent', id: x.id, name: x.name }))];
  const meId = S.me.role === 'kid' ? S.me.kidId : S.me.parentId;
  return `<header class="top"><div class="top-row"><h1>הגדרות</h1></div>${cheerLine()}</header>
    <div class="wrap">
      ${!isParent() && k ? `<section class="card form">
        <h2>הפרטים שלי</h2>
        <label class="fld"><span>שם</span><input id="s-name" value="${esc(k.name)}" maxlength="20"></label>
        <div class="fld"><span>אני</span><div class="chips">${chip('kset', 'gender', 'm', 'בן', k.gender === 'm')}${chip('kset', 'gender', 'f', 'בת', k.gender === 'f')}</div></div>
        <div class="fld"><span>כיתה</span><div class="chips">${GRADES.map(([g, l]) => chip('kset', 'grade', g, l, k.grade === g)).join('')}</div>
          <small class="hint">בכיתה ${GRADES.find(x => x[0] === k.grade)?.[1]}: עד ${DAILY_CAP[k.grade]} ${DAILY_CAP[k.grade] === 1 ? 'רבע שעה' : 'רבעי שעה'} של לימוד ביום.</small></div>
        <div class="fld"><span>הצבע שלי</span><div class="chips">${Object.entries(THEMES).map(([key, t]) => chip('kset', 'theme', key, `<i class="sw" style="background:${t.c}"></i>${t.name}`, k.theme === key)).join('')}</div></div>
      </section>
      <section class="card form">
        <h2>${icon('bell')} תזכורות</h2>
        <label class="fld inline-fld"><span>תזכורת יומית בשעה</span><input type="time" id="s-rem" value="${esc(k.reminder || '16:00')}"></label>
        <label class="switch"><input type="checkbox" id="s-eve" ${k.evening !== false ? 'checked' : ''}><span>תזכורת נוספת ב-19:30, רק אם עוד לא סימנתי V</span></label>
        <p class="note">התזכורות יתחילו לפעול בשלב הבא, כשנחבר את השרת.</p>
      </section>
      <section class="card">
        <h2>${icon('moon')} הימים החופשיים שלי</h2>
        ${offDays.length ? `<div class="chips">${offDays.map(d => `<button class="chip" data-act="toggle-off" data-d="${d}" aria-pressed="true">${D.DAYS_SHORT[D.weekday(d)]} ${D.fmtShort(d)} ${icon('x')}</button>`).join('')}</div>` : `<p class="rest">אין ימים חופשיים מסומנים.</p>`}
        <p class="note">מסמנים יום חופשי בלוח השנה: מקישים על היום ובוחרים "ביום הזה אני לא ${G('לומד', 'לומדת')}".</p>
      </section>` : ''}
      <section class="card">
        <h2>${icon('user')} המשפחה</h2>
        <p>קוד המשפחה: <b class="code">${esc(S.familyCode || '')}</b></p>
        <p class="note">${isParent() ? 'ילדים שנרשמים עם הקוד הזה יופיעו אצלך.' : 'ההורים נכנסים עם הקוד הזה כדי לראות את התכנית שלך.'} הסנכרון בין טלפונים יעבוד בשלב הבא.</p>
      </section>
      <section class="card">
        <h2>${icon('phone')} התקנה בטלפון</h2>
        <p>הקישור לשליחה לבני המשפחה: <b dir="ltr">tinyurl.com/tichnuni</b> <button class="btn small" data-act="copy-link">העתקה</button></p>
        ${standalone ? `<p>האפליקציה מותקנת. ${icon('check')}</p>` : ios ? `<ol class="steps"><li>פותחים את הקישור ב-Safari</li><li>לוחצים על כפתור השיתוף ${icon('share')}</li><li>בוחרים "הוספה למסך הבית"</li></ol>` :
          `<p>${installEvt ? '' : 'פותחים את הקישור ב-Chrome ובוחרים "התקנת אפליקציה" בתפריט.'}</p>${installEvt ? `<button class="btn" data-act="install">${icon('phone')} התקנה</button>` : ''}`}
      </section>
      <section class="card">
        <h2>משתמשים במכשיר הזה</h2>
        <div class="chips">${profiles.map(p => chip('switch', 'id', p.id, `${icon('user')} ${esc(p.name)}${p.role === 'parent' ? ' (הורה)' : ''}`, p.id === meId, `data-role="${p.role}" data-id="${esc(p.id)}"`)).join('')}
        <button class="chip add" data-act="add-user">${icon('plus')} משתמש חדש</button></div>
        <button class="btn link danger" data-act="wipe">מחיקת כל הנתונים במכשיר</button>
      </section>
      <p class="ver">${APP_NAME} · גרסה ${APP_VERSION}</p>
    </div>`;
}

// ---------- sheet, toast, confetti, sound ----------
function openSheet(html) {
  const s = $('#sheet');
  s.querySelector('.sheet-body').innerHTML = html;
  s.classList.add('open');
  s.setAttribute('aria-hidden', 'false');
  afterRender();
}
function closeSheet() { const s = $('#sheet'); s.classList.remove('open'); s.setAttribute('aria-hidden', 'true'); }
let confirmFn = null;
function confirmSheet(title, text, ok, fn, danger = false) {
  confirmFn = fn;
  openSheet(`<h2>${title}</h2>${text ? `<div class="confirm-text">${text}</div>` : ''}<div class="row"><button class="btn ${danger ? 'danger-btn' : ''}" data-act="confirm-ok">${ok}</button><button class="btn ghost" data-act="close">ביטול</button></div>`);
}

let toastTimer;
function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
function confetti(big = false) {
  if (reduced()) return;
  const c = $('#confetti'), x = c.getContext('2d');
  c.width = innerWidth; c.height = innerHeight;
  const cols = ['#ffd23f', '#ff5d8f', '#2f6ff0', '#0fa08c', '#ee7d0e', '#7552e6'];
  const parts = Array.from({ length: big ? 160 : 60 }, () => ({
    x: innerWidth / 2 + (Math.random() - 0.5) * 120, y: innerHeight * 0.45,
    vx: (Math.random() - 0.5) * (big ? 16 : 10), vy: -Math.random() * (big ? 16 : 11) - 4,
    r: Math.random() * 6 + 4, c: cols[Math.floor(Math.random() * cols.length)], a: Math.random() * 6,
  }));
  let f = 0;
  const step = () => {
    x.clearRect(0, 0, c.width, c.height);
    for (const p of parts) {
      p.vy += 0.45; p.x += p.vx; p.y += p.vy; p.a += 0.2;
      x.save(); x.translate(p.x, p.y); x.rotate(p.a); x.fillStyle = p.c; x.fillRect(-p.r / 2, -p.r / 4, p.r, p.r / 2); x.restore();
    }
    if (++f < 90) requestAnimationFrame(step); else x.clearRect(0, 0, c.width, c.height);
  };
  step();
}
let actx;
function chime(big = false) {
  try {
    actx ||= new (window.AudioContext || window.webkitAudioContext)();
    const notes = big ? [523, 659, 784, 1047] : [659, 988];
    notes.forEach((f, i) => {
      const o = actx.createOscillator(), g = actx.createGain();
      o.type = 'sine'; o.frequency.value = f;
      const t = actx.currentTime + i * 0.11;
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.18, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
      o.connect(g).connect(actx.destination); o.start(t); o.stop(t + 0.4);
    });
  } catch { /* no audio */ }
}

// ---------- actions ----------
const actions = {
  tab: el => { draft = null; if (el.dataset.v === 'add') go('eventForm', {}); else go(el.dataset.v); },
  go: el => { if (el.dataset.v !== 'welcome') draft = null; go(el.dataset.v); },
  back: () => { draft = null; if (depth > 0) history.back(); else go('home', {}, true); },
  close: () => closeSheet(),
  'confirm-ok': () => { closeSheet(); const f = confirmFn; confirmFn = null; f && f(); },
  dpick: el => {
    const v = el.dataset.k === 'grade' ? Number(el.dataset.v) : el.dataset.v;
    draft[el.dataset.k] = v;
    el.parentElement.querySelectorAll('.chip').forEach(c => c.setAttribute('aria-pressed', c === el));
    if (el.dataset.k === 'theme') document.documentElement.style.setProperty('--c', THEMES[v].c);
  },
  'onb-kid-save': () => {
    const name = $('#f-name').value.trim();
    if (!name) { toast('רגע, מה השם שלך?'); $('#f-name').focus(); return; }
    const code = $('#f-code')?.value.trim();
    if (code && !/^\d{6}$/.test(code)) { toast('קוד משפחה הוא 6 ספרות'); return; }
    S.familyCode ||= code || newFamilyCode();
    const id = uid();
    S.kids[id] = { id, name, gender: draft.gender, grade: draft.grade, theme: draft.theme, reminder: '16:00', evening: true, blocked: [], subjects: [] };
    S.me = { role: 'kid', kidId: id };
    save(); draft = null;
    splash(true);
    go('home', {}, true);
  },
  'onb-parent-save': () => {
    const name = $('#f-name').value.trim();
    const code = $('#f-code').value.trim();
    if (!name) { toast('מה השם שלך?'); return; }
    if (!/^\d{6}$/.test(code)) { toast('קוד משפחה הוא 6 ספרות'); return; }
    if (S.familyCode && S.familyCode !== code) { toast('הקוד לא תואם למשפחה במכשיר הזה'); return; }
    S.familyCode = code;
    const id = uid();
    S.parents.push({ id, name });
    S.me = { role: 'parent', parentId: id, name };
    save();
    splash(true);
    go('home', {}, true);
  },
  switch: el => {
    const { role, id } = el.dataset;
    S.me = role === 'kid' ? { role, kidId: id } : { role, parentId: id, name: S.parents.find(p => p.id === id)?.name };
    save(); splash(true); go('home', {}, true);
  },
  'add-user': () => { S.me = null; save(); draft = null; go('welcome', {}, true); },
  wipe: () => confirmSheet('למחוק הכל?', '<p>כל האירועים, התכניות והמשתמשים במכשיר הזה יימחקו.</p>', 'כן, למחוק', () => { reset(); location.reload(); }, true),
  kid: el => { viewKid = el.dataset.v; render(); },
  'open-ev': el => { closeSheet(); go('eventPage', { id: el.dataset.id }); },
  'edit-ev': el => { draft = null; go('eventForm', { id: el.dataset.id }); },
  'add-on': el => { closeSheet(); draft = null; go('eventForm', { date: el.dataset.d }); },
  month: el => { view.p = { m: el.dataset.v }; try { history.replaceState(view, ''); } catch { } render(); },
  day: el => daySheet(el.dataset.d),
  print: () => {
    if (inFrame) { toast('ההדפסה תעבוד מתוך האפליקציה המותקנת'); return; }
    try { window.print(); } catch { toast('ההדפסה לא זמינה כאן'); }
  },
  fpick: el => {
    collect();
    const { k, v } = el.dataset;
    draft[k] = v;
    if (k === 'type' && (v === 'test' || v === 'reading') && !draft.pages?.length) draft.pages = [{ label: '', from: '', to: '' }];
    rerenderForm();
  },
  'frm-add': el => {
    collect();
    const k = el.dataset.k;
    const blank = { pages: { label: '', from: '', to: '' }, exercises: { label: '', count: '' }, links: { url: '', label: '' }, topics: { text: '' } }[k];
    (draft[k] ||= []).push(blank);
    rerenderForm();
    const ins = document.querySelectorAll(`[data-f^="${k}.${draft[k].length - 1}."]`);
    ins[0]?.focus();
  },
  'frm-del': el => {
    collect();
    const k = el.dataset.k, i = Number(el.dataset.v);
    draft[k].splice(i, 1);
    rerenderForm();
  },
  paste: async () => {
    const ta = $('#f-msg');
    try {
      if (navigator.clipboard?.read) {
        const items = await navigator.clipboard.read();
        const imgs = [];
        for (const it of items) {
          const imgType = it.types.find(t => t.startsWith('image/'));
          if (imgType) imgs.push(new File([await it.getType(imgType)], 'צילום מסך', { type: imgType }));
          else if (it.types.includes('text/plain')) {
            const txt = await (await it.getType('text/plain')).text();
            ta.value = (ta.value ? ta.value + '\n' : '') + txt;
          }
        }
        draft.message = ta.value; updateSuggest();
        if (imgs.length) await addFiles(imgs);
        return;
      }
      const txt = await navigator.clipboard.readText();
      ta.value = (ta.value ? ta.value + '\n' : '') + txt;
      draft.message = ta.value; updateSuggest();
    } catch {
      ta.focus();
      toast('לחיצה ארוכה בתיבה ואז "הדבק"');
    }
  },
  'apply-suggest': () => {
    collect();
    const g = suggestion;
    if (!g) return;
    if (g.type) draft.type = g.type;
    if (g.subject) {
      draft.subject = g.subject;
      const k = kid();
      if (!subjects(k).some(s => s[0] === g.subject)) { (k.subjects ||= []).push(g.subject); save(); }
    }
    if (g.date) draft.date = g.date;
    if (g.pages) draft.pages = g.pages.map(p => ({ ...p }));
    if (g.exercises && draft.type === 'test') draft.exercises = g.exercises.map(x => ({ ...x }));
    if (g.topics) draft.topics = g.topics.map(x => ({ ...x }));
    if (g.links) for (const l of g.links) if (!draft.links.some(x => x.url === l.url)) draft.links.push({ ...l });
    rerenderForm();
    toast('מילאתי. כדאי לבדוק שהכל נכון');
    document.querySelector('.form-h')?.scrollIntoView({ behavior: reduced() ? 'auto' : 'smooth', block: 'start' });
  },
  'add-subject': () => {
    collect();
    openSheet(`<h2>מקצוע חדש</h2><label class="fld"><span>שם המקצוע</span><input id="new-sub" maxlength="20" placeholder="למשל: אומנות"></label>
      <div class="row"><button class="btn" data-act="save-subject">הוספה</button><button class="btn ghost" data-act="close">ביטול</button></div>`);
    setTimeout(() => $('#new-sub')?.focus(), 250);
  },
  'save-subject': () => {
    const n = $('#new-sub').value.trim();
    if (!n) return;
    const k = kid();
    if (!subjects(k).some(s => s[0] === n)) (k.subjects ||= []).push(n);
    draft.subject = n;
    save(); closeSheet(); rerenderForm();
  },
  'ev-save': () => {
    collect();
    const k = kid();
    const e = draft;
    if (!e.date) { toast('צריך לבחור תאריך'); return; }
    e.title = e.title || autoTitle(e);
    e.pages = (e.pages || []).filter(r => r.from || r.to || r.label);
    e.exercises = (e.exercises || []).filter(r => r.count);
    e.links = (e.links || []).filter(r => r.url);
    e.topics = (e.topics || []).filter(r => r.text);
    const isNew = !e.id;
    if (isNew) { e.id = uid(); e.kidId = k.id; e.created = Date.now(); e.planned = false; }
    delete e._for;
    const prev = S.events[e.id];
    S.events[e.id] = e;
    if (prev) (prev.files || []).filter(f => !e.files.some(x => x.id === f.id)).forEach(f => delFile(f.id));
    if (e.planned) replan(k); else save();
    draft = null;
    toast(isNew ? 'האירוע נשמר!' : 'השינויים נשמרו');
    go('eventPage', { id: e.id }, true);
  },
  'del-ev': el => {
    const e = S.events[el.dataset.id];
    confirmSheet('למחוק את האירוע?', `<p>${esc(e.title)} וכל התכנית שלו יימחקו.</p>`, 'מחיקה', () => {
      const k = kid();
      (e.files || []).forEach(f => delFile(f.id));
      Object.values(S.tasks).filter(t => t.eventId === e.id).forEach(t => delete S.tasks[t.id]);
      delete S.events[e.id];
      replan(k);
      toast('האירוע נמחק');
      go('home', {}, true);
    }, true);
  },
  build: el => {
    const k = kid();
    const e = S.events[el.dataset.id];
    const first = !e.planned;
    e.planned = true;
    replan(k);
    const n = kidTasks(k).filter(t => t.eventId === e.id && !t.done).length;
    render();
    confetti();
    chime();
    toast(first ? `התכנית מוכנה! ${n} רבעי שעה עד ${D.relDays(e.date) === 'מחר' ? 'מחר' : D.fmtShort(e.date)}` : 'התכנית סודרה מחדש');
  },
  respread: () => { replan(kid()); render(); toast('סידרתי מחדש. ממשיכים!'); },
  'keep-missed': () => { S.dismissedMissed = D.today(); save(); render(); },
  'toggle-off': el => {
    const k = kid();
    const d = el.dataset.d;
    k.blocked ||= [];
    if (k.blocked.includes(d)) {
      k.blocked = k.blocked.filter(x => x !== d);
      replan(k);
      closeSheet(); render(); toast('היום חזר להיות יום רגיל');
      return;
    }
    const warns = dayOffWarnings({ grade: k.grade, blocked: k.blocked, events: kidEvents(k).filter(e => e.planned), tasks: kidTasks(k), today: D.today(), date: d });
    const apply = () => { k.blocked.push(d); replan(k); closeSheet(); render(); toast('סומן כיום חופשי. התכנית התעדכנה.'); };
    if (warns.length) confirmSheet(`${icon('warn')} רגע, שימ${G('', 'י')} לב`, warns.map(w => `<p>${esc(w)}</p>`).join('') + `<p>אפשר לסמן בכל זאת, והתכנית תסתדר מחדש.</p>`, 'לסמן בכל זאת', apply);
    else apply();
  },
  kset: el => {
    const k = kid();
    const { k: key, v } = el.dataset;
    k[key] = key === 'grade' ? Number(v) : v;
    if (key === 'grade') replan(k); else save();
    render();
  },
  'copy-link': async () => {
    try { await navigator.clipboard.writeText('https://tinyurl.com/tichnuni'); toast('הקישור הועתק. אפשר להדביק בוואטסאפ!'); }
    catch { toast('לא הצלחתי להעתיק. הקישור: tinyurl.com/tichnuni'); }
  },
  install: async () => { if (installEvt) { installEvt.prompt(); await installEvt.userChoice; installEvt = null; render(); } },
  'open-file': async el => {
    const b = await getFile(el.dataset.id);
    if (!b) { toast('הקובץ לא נמצא במכשיר'); return; }
    const url = URL.createObjectURL(b);
    if (el.dataset.mime.startsWith('image/')) openSheet(`<img class="full" src="${url}" alt="">`);
    else { const a = document.createElement('a'); a.href = url; a.target = '_blank'; a.rel = 'noopener'; a.click(); }
  },
};

function rerenderForm() {
  const y = window.scrollY;
  $('#view').innerHTML = eventForm(view.p);
  afterRender();
  window.scrollTo(0, y);
}

document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (!el || el.tagName === 'INPUT') return;
  if (el.closest('#sheet') && el === $('#sheet')) return;
  const fn = actions[el.dataset.act];
  if (fn) { e.preventDefault(); fn(el); }
});
$('#sheet').addEventListener('click', e => { if (e.target.id === 'sheet') closeSheet(); });

document.addEventListener('change', async e => {
  const el = e.target;
  if (el.dataset.act === 'toggle') {
    const t = S.tasks[el.dataset.id];
    if (!t) return;
    t.done = el.checked;
    t.doneAt = el.checked ? Date.now() : null;
    save();
    const k = kid();
    const todays = kidTasks(k).filter(x => x.date === D.today());
    const allDone = el.checked && todays.length && todays.every(x => x.done) && t.date === D.today();
    if (el.checked) {
      confetti(allDone); chime(allDone);
      toast(allDone ? `סיימת את כל המשימות של היום! ${pick([['אלוף!', 'אלופה!'], 'איזה כיף!', 'כל הכבוד!'], k.gender)}` : pick(DONE_CHEERS, k.gender));
    }
    const sheetOpen = $('#sheet').classList.contains('open');
    setTimeout(() => { render(); if (sheetOpen && view.name === 'calendar') { /* keep sheet */ } }, 350);
  }
  if (el.id === 'f-files') await addFiles([...el.files]);
  const k = kid();
  if (el.id === 's-name' && el.value.trim()) { k.name = el.value.trim(); save(); }
  if (el.id === 's-rem') { k.reminder = el.value; save(); toast('נשמר'); }
  if (el.id === 's-eve') { k.evening = el.checked; save(); }
});

function updateSuggest() { const s = $('#suggest'); if (s) s.innerHTML = suggestHTML(); }
let sugTimer;
document.addEventListener('input', e => {
  if (e.target.id !== 'f-msg') return;
  draft.message = e.target.value;
  clearTimeout(sugTimer);
  sugTimer = setTimeout(updateSuggest, 250);
});
document.addEventListener('paste', e => {
  if (view.name !== 'eventForm') return;
  const files = [...(e.clipboardData?.files || [])];
  if (files.length) { e.preventDefault(); addFiles(files); }
});
document.addEventListener('dragover', e => { if (view.name === 'eventForm') { e.preventDefault(); $('#drop')?.classList.add('over'); } });
document.addEventListener('dragleave', e => { if (e.target.id === 'drop') e.target.classList.remove('over'); });
document.addEventListener('drop', e => {
  if (view.name !== 'eventForm') return;
  e.preventDefault();
  $('#drop')?.classList.remove('over');
  const files = [...(e.dataTransfer?.files || [])];
  if (files.length) addFiles(files);
  else {
    const txt = e.dataTransfer?.getData('text/plain');
    if (txt) { const ta = $('#f-msg'); ta.value = (ta.value ? ta.value + '\n' : '') + txt; draft.message = ta.value; updateSuggest(); }
  }
});

// ---------- install prompt ----------
let installEvt = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; if (view.name === 'settings') render(); });

// ---------- splash ----------
function splash(force = false) {
  const sp = $('#splash');
  const name = S.me?.role === 'kid' ? kid()?.name : S.me?.name;
  if (!name && !force) { sp.classList.remove('show'); return; }
  sp.querySelector('.greet').textContent = D.greeting(name || '');
  sp.querySelector('.cheer-s').textContent = pick(CHEERS, kid()?.gender);
  sp.classList.add('show');
  sp.onclick = () => sp.classList.remove('show');
  setTimeout(() => sp.classList.remove('show'), 1900);
}

// ---------- boot ----------
$('#splash .logo-slot').innerHTML = LOGO;
cheer = pick(CHEERS, kid()?.gender);
if (S.me) {
  // A new day: move nothing automatically, but drop tasks of events that were deleted.
  for (const t of Object.values(S.tasks)) if (!S.events[t.eventId]) delete S.tasks[t.id];
  save();
  view = { name: 'home', p: {} };
} else view = { name: 'welcome', p: {} };
try { history.replaceState(view, ''); } catch { }
render();
splash();

if ('serviceWorker' in navigator && !inFrame && location.protocol === 'https:') {
  // A new version takes over by itself; reload once so the screen shows it.
  let reloaded = false;
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloaded) return;
    reloaded = true;
    if (view.name === 'eventForm') { toast('עודכנה גרסה חדשה. היא תופיע בפתיחה הבאה.'); return; }
    location.reload();
  });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => reg.update()).catch(() => { });
}
