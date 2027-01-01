import * as D from './dates.js';
import { hebDate, hebDay, holidaysOn, isSchoolOff } from './holidays.js';
import { schedule, makeUnits, buildUnits, dayOffWarnings, DAILY_CAP, SESSIONS_TIP, summarize, measure } from './planner.js';
import { load, save, reset, uid, newFamilyCode, putFile, getFile, delFile, shrinkImage, onSave } from './store.js';
import * as sync from './sync.js';
import { icon, LOGO, MASCOT } from './icons.js';
import { analyze, splitEvents } from './parse.js';
import { extractFile } from './extract.js';
const APP_VERSION = '0.15.0';
import { APP_NAME, TYPES, SUBJECTS, SUBJECTS_MIDDLE, extraColor, THEMES, GRADES, CHEERS, DONE_CHEERS, pick } from './content.js';

const S = load();
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inFrame = (() => { try { return window.self !== window.top; } catch { return true; } })();

let view = { name: 'home', p: {} };
let depth = 0;           // how many screens we pushed, for the back button
let viewKid = null;
let homeDay = null;     // which day the home card shows (today by default)      // parent: which kid is shown
let draft = null;        // onboarding / event form scratch
let cheer = '';
let renderLater = false;   // a sync update arrived while the user was busy

// ---------- data helpers ----------
const isParent = () => S.me?.role === 'parent';
function kid() {
  if (S.me?.role === 'kid') return S.kids[S.me.kidId];
  return S.kids[viewKid] || Object.values(S.kids)[0] || null;
}
const G = (m, f) => (kid()?.gender === 'f' ? f : m);
const kidEvents = k => Object.values(S.events).filter(e => e.kidId === k.id).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
const kidTasks = k => Object.values(S.tasks).filter(t => t.kidId === k.id);
const baseSubjects = k => ((k?.grade || 4) >= 7 ? SUBJECTS_MIDDLE : SUBJECTS);
const subjects = k => [...baseSubjects(k), ...(k?.subjects || []).map((s, i) => [s, extraColor(i)])];
const subjectColor = (k, name) => (subjects(k).find(s => s[0] === name) || SUBJECTS_MIDDLE.find(s => s[0] === name) || SUBJECTS.find(s => s[0] === name) || [, '#6f7a8e'])[1];
// The text reader knows all subjects; fit its answer to the kid's school stage.
function fitSubject(k, name, text) {
  if (!name) return name;
  const middle = (k?.grade || 4) >= 7;
  if (middle && name === 'שפה') return /ספרות/.test(text) ? 'ספרות' : 'לשון';
  if (middle && name === 'מולדת וחברה') return 'אזרחות';
  if (!middle && (name === 'לשון' || name === 'ספרות')) return 'שפה';
  if (!middle && name === 'אזרחות') return 'מולדת וחברה';
  return name;
}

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
  renderLater = false;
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

const TAB_VIEWS = ['home', 'calendar', 'timetable', 'settings'];
function render() {
  applyTheme();
  const screens = { welcome, onbKid, onbParent, guide, home, calendar, timetable, eventForm, eventPage, settings };
  if (!S.me && !['welcome', 'onbKid', 'onbParent', 'guide'].includes(view.name)) view = { name: 'welcome', p: {} };
  $('#view').innerHTML = screens[view.name](view.p);
  $('#view').dataset.view = view.name;
  const tabs = $('#tabs');
  tabs.hidden = !TAB_VIEWS.includes(view.name);
  tabs.innerHTML = [
    ['home', 'home', 'מה לפנינו'],
    ['calendar', 'calendar', 'לוח שנה'],
    isParent() || !kid() ? null : ['add', 'plus', 'הוסף אירוע'],
    ['timetable', 'table', 'מערכת'],
    ['settings', 'gear', 'הגדרות'],
  ].filter(Boolean).map(([v, ic, label]) => `<button data-act="tab" data-v="${v}" class="${v === 'add' ? 'tab-add' : ''}" aria-current="${view.name === v}">${icon(ic)}<span>${label}</span></button>`).join('');
  afterRender();
}

// ---------- files shared through the server ----------
// The kid's phone uploads each attached file once (f.cloud = number of pieces);
// other phones download it the first time it's opened, and keep a copy.
const fileRec = id => { for (const e of Object.values(S.events)) { const f = (e.files || []).find(x => x.id === id); if (f) return f; } return null; };
async function fileBlob(id, loud = false) {
  const local = await getFile(id);
  if (local) return local;
  const f = fileRec(id);
  if (!f?.cloud) return null;
  if (loud) toast('מוריד את הקובץ…');
  const b = await sync.downloadFile(id);
  if (b) await putFile(id, b);
  return b;
}
function dropFile(f) { delFile(f.id); if (f.cloud) sync.removeFile(f.id, f.cloud); }
let sharing = false;
async function shareFiles() {
  if (sharing || !S.familyCode || isParent()) return;
  sharing = true;
  try {
    const mine = S.sync?.mine || [];
    for (const e of Object.values(S.events)) {
      if (!mine.includes(e.kidId)) continue;
      for (const f of e.files || []) {
        if (f.cloud) continue;
        const b = await getFile(f.id);
        if (!b) continue;
        const n = await sync.uploadFile(f.id, b, f.mime);
        if (!n) return;
        f.cloud = n;
        save();
      }
    }
  } finally { sharing = false; }
}

function afterRender() {
  document.querySelectorAll('[data-file]').forEach(async el => {
    const b = await fileBlob(el.dataset.file);
    if (b && el.tagName === 'IMG') el.src = URL.createObjectURL(b);
  });
}

// ---------- shared bits ----------
const cheerLine = () => `<p class="cheer">${icon('sparkle')}<span>${esc(cheer)}</span></p>`;
const chip = (act, k, v, label, on, extra = '') => `<button type="button" class="chip" data-act="${act}" data-k="${k}" data-v="${esc(v)}" aria-pressed="${!!on}" ${extra}>${label}</button>`;

function taskRow(t, showEvent = true, full = false) {
  const ev = S.events[t.eventId];
  const k = kid();
  const col = ev ? subjectColor(k, ev.subject) : '#888';
  return `<label class="task ${t.done ? 'done' : ''} ${t.kind === 'review' ? 'review' : ''}">
    <input type="checkbox" data-act="toggle" data-id="${esc(t.id)}" ${t.done ? 'checked' : ''} ${isParent() ? 'disabled' : ''}>
    <span class="box">${icon('check')}</span>
    <span class="t-body"><span class="t-text">${esc(t.text)}</span>
    ${full && t.group ? `<small class="u-group">${esc(t.group)}</small>` : ''}
    ${full && t.detail ? `<small class="u-detail">${esc(t.detail)}</small>` : ''}
    ${t.items?.length ? `<ul class="t-items">${t.items.map(i => `<li><span>${esc(i.text)}</span>${full && i.detail ? `<small class="u-detail">${esc(i.detail)}</small>` : ''}${i.links?.length ? `<span class="res">${i.links.map(l => `<a href="${linkHref(l.url)}" target="_blank" rel="noopener">${icon('link')}${esc(linkName(l))}</a>`).join('')}</span>` : ''}</li>`).join('')}</ul>` : ''}
    ${ev && (t.items || t.kind === 'review') && hasMaterials(ev) ? `<button type="button" class="mat-btn" data-act="mats" data-id="${esc(ev.id)}">${icon('clip')} לחומרים שפורסמו</button>` : ''}
    ${t.links?.length ? `<span class="res">${t.links.map(l => `<a href="${linkHref(l.url)}" target="_blank" rel="noopener">${icon('link')}${esc(linkName(l))}</a>`).join('')}</span>` : ''}
    ${showEvent && ev ? `<span class="t-ev"><i style="background:${col}"></i>${esc(ev.title)} · ${D.relDays(ev.date)}</span>` : ''}</span>
  </label>`;
}

// On the home screen a kid can swipe an event sideways to delete it.
function swipeCard(e) {
  if (isParent()) return eventCard(e);
  return `<div class="swipe" data-id="${esc(e.id)}"><div class="swipe-bg" aria-hidden="true">${icon('trash')}${icon('trash')}</div>${eventCard(e)}</div>`;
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
      <span class="ev-meta">${icon(TYPES[e.type].icon)} ${TYPES[e.type].label} · ${esc(e.subject)} · <b>${e.closed ? `${icon('check')} הושלם` : D.relDays(e.date)}</b></span>
      ${e.closed ? '' : e.planned && ts.length ? `<span class="bar"><i style="width:${Math.round((done / ts.length) * 100)}%"></i></span>` : e.date > D.today() && !isParent() ? `<span class="ev-hint">עוד אין תכנית לימוד</span>` : ''}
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
    ${profiles.length ? '' : `<button class="btn link" data-act="restore">כבר נרשמתם בטלפון אחר? כניסה עם קוד המשפחה</button>`}
    ${profiles.length ? `<div class="profiles"><h2>${S.familyCode && !S.me ? 'מי אתם? בוחרים שם' : 'כבר נרשמת במכשיר הזה?'}</h2>${profiles.map(p => `<button class="chip" data-act="switch" data-role="${p.role}" data-id="${esc(p.id)}">${icon('user')} ${esc(p.name)}${p.role === 'parent' ? ' (הורה)' : ''}</button>`).join('')}</div>` : ''}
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
    <p class="note">${icon('key')} עוד אין לכם קוד? קודם נרשמים בטלפון של הילד, והקוד יופיע אצלו במסך הבית.</p>
    <label class="fld"><span>השם שלך</span><input id="f-name" maxlength="20" placeholder="למשל: אבא, אמא, יעל"></label>
    <label class="fld"><span>קוד המשפחה</span><input id="f-code" inputmode="numeric" maxlength="6" placeholder="הקוד מופיע במסך הבית אצל הילד" value="${esc(S.familyCode || '')}"></label>
    <button class="btn big" data-act="onb-parent-save">כניסה</button>
    <button class="btn link" data-act="go" data-v="welcome">חזרה</button>
  </section>`;
}

// ---------- how-to guide (first open, and from settings) ----------
const meKey = () => S.me ? (S.me.role === 'kid' ? S.me.kidId : S.me.parentId) : '';
const startView = () => 'home';
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isInstalled = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
function installSteps() {
  if (isIOS()) {
    const safari = !/CriOS|FxiOS|EdgiOS|GSA|FBAN|FBAV|Instagram|WhatsApp/.test(navigator.userAgent);
    return `${safari ? '' : `<p class="g-warn">${icon('warn')} באייפון מתקינים רק מ-Safari. מעתיקים את הקישור ופותחים אותו ב-Safari.</p>`}
      <ol class="g-steps"><li>לוחצים על כפתור השיתוף ${icon('share')} בתחתית המסך</li><li>גוללים ובוחרים <b>"הוספה למסך הבית"</b></li><li>לוחצים <b>"הוסף"</b></li></ol>`;
  }
  if (installEvt) return `<button class="btn big" data-act="install">${icon('phone')} התקנה עכשיו</button>`;
  return `<ol class="g-steps"><li>פותחים את הקישור ב-Chrome</li><li>לוחצים על התפריט <b>⋮</b> למעלה</li><li>בוחרים <b>"התקנת אפליקציה"</b> או <b>"הוספה למסך הבית"</b></li></ol>`;
}
function installSlide() {
  if (isInstalled()) return [];
  return [[`<div class="g-art" style="--g:#2f6f86">${icon('phone')}</div>`, 'מתקינים במסך הבית', `ככה תכנוני ייפתח כמו כל אפליקציה, בלי לחפש את הקישור${isIOS() ? ', והתזכורות יוכלו לעבוד' : ''}.<span class="g-install">${installSteps()}</span>`]];
}
// The quarter-hour rule, for the guide.
const QH_TEXT = grade => `כל משימה היא רבע שעה. אחריה כדאי לקחת הפסקה, ואפשר לחזור לעוד רבע שעה בהמשך היום.<br><b>${grade ? `כלל אצבע לכיתה ${GRADES.find(x => x[0] === grade)?.[1]}: ${SESSIONS_TIP[grade]}.` : 'כלל אצבע: בכיתה ד׳ רבע שעה ביום, בכיתה ה׳ פעמיים, ומכיתה ו׳ שלוש פעמים ויותר, לפי הצורך.'}</b>`;
function guideSlides() {
  if (!S.me) return [
    [MASCOT('g-mascot'), 'היי, אני תכנוני!', 'אני עוזר לתכנן את הלמידה לקראת מבחנים, עבודות וקריאת ספרים, צעד קטן כל יום. ככה זה עובד:'],
    [`<div class="g-art" style="--g:#c2410c">${icon('phone')}</div>`, 'מתחילים מהטלפון של הילד', '<b>קודם</b> מתקינים את תכנוני בטלפון של הילד, והוא נרשם בו. בהרשמה נוצר <b>קוד המשפחה</b>.<br><b>אחר כך</b> ההורים מתקינים בטלפון שלהם, בוחרים "אני הורה" ומקלידים את הקוד. יש כמה ילדים? הראשון נרשם בלי קוד, והאחים נרשמים כל אחד בטלפון שלו ומקלידים את אותו קוד בשדה "קוד משפחה".'],
    [`<div class="g-art" style="--g:#2f6ff0">${icon('plus')}</div>`, 'מוסיפים אירוע', 'לוחצים על ה-+ ומדביקים את ההודעה מהמורה, או מצרפים צילום או קובץ. אני קורא אותה וממלא את הפרטים: מה, באיזה מקצוע ומתי.'],
    [`<div class="g-art" style="--g:#7552e6">${icon('sparkle')}</div>`, 'בונים תכנית', 'בלחיצה אחת אני מחלק את החומר למשימות קטנות על פני הימים שנשארו. לפני מבחן אני תמיד משאיר יום לחזרה.'],
    [`<div class="g-art" style="--g:#0e8fb8">${icon('bell')}</div>`, 'רבע שעה בכל פעם', QH_TEXT()],
    [`<div class="g-art" style="--g:#0fa08c">${icon('check')}</div>`, 'מסמנים V כל יום', 'בכל יום מחכות המשימות של היום. מסמנים V על מה שעשיתם, ואני מזכיר בשעה שבוחרים מה מחכה היום.'],
    [`<div class="g-art" style="--g:#ee7d0e">${icon('calendar')}</div>`, 'לוח שנה ומערכת', 'בלוח השנה רואים את כל המבחנים וההגשות, ובמערכת השעות רואים מה יש מחר, כדי לארוז את התיק.'],
    [`<div class="g-art" style="--g:#64748b">${icon('moon')}</div>`, 'ימים בלי לימוד', 'יש יום שאי אפשר או שלא מתחשק ללמוד בו? חוג, טיול, יום הולדת? בטאב <b>לוח שנה</b> למטה מקישים על היום ובוחרים "ביום הזה אני לא לומד". אני מסדר את התכנית מחדש בלי משימות ביום הזה, ומזהיר אם הוא קרוב מדי למבחן.'],
    [`<div class="g-art" style="--g:#e5397a">${icon('key')}</div>`, 'קוד המשפחה', 'כשהילד נרשם, הוא מקבל <b>קוד משפחה</b> של 6 ספרות. הקוד מופיע במסך הבית. ההורים (ואחים) מתקינים את תכנוני בטלפון שלהם, בוחרים "אני הורה" ומקלידים את הקוד, ואז רואים את התכנית. את התכנית עצמה מנהלים הילדים.'],
    ...installSlide(),
  ];
  const k = kid();
  const n = S.me?.role === 'kid' && k ? k.name : '';
  const art = (ic, col) => `<div class="g-art" style="--g:${col}">${icon(ic)}</div>`;
  if (isParent()) return [
    [MASCOT('g-mascot'), 'שלום להורים!', 'תכנוני עוזר לילדים לתכנן את הלמידה לקראת מבחנים, עבודות וקריאת ספרים. הילדים מנהלים את התכנית בעצמם, ואתם רואים אותה.'],
    [art('key', '#c2410c'), 'קוד המשפחה', `${S.familyCode ? `קוד המשפחה שלכם הוא <b dir="ltr">${esc(S.familyCode)}</b>. ` : ''}הוא מופיע במסך הבית. עם הקוד הזה נכנסים לתכנוני בטלפון נוסף, למשל של ההורה השני.`],
    [art('user', '#2f6ff0'), 'רואים את כל הילדים', 'אם יש לכם יותר מילד אחד, בוחרים למעלה במסך את הילד שרוצים לראות. כל ילד שנרשם עם קוד המשפחה מופיע כאן לבד.'],
    [art('check', '#0fa08c'), 'מה הספיקו היום', 'בכרטיס "היום של…" רואים את המשימות של היום ומה כבר סומן ב-V. מחליקים את הכרטיס לצדדים כדי לראות ימים אחרים.'],
    [art('calendar', '#ee7d0e'), 'לוח שנה ומערכת', 'בלוח השנה מסומנים כל המבחנים וההגשות, ואפשר גם להדפיס אותו. בטאב "מערכת" רואים את מערכת השעות.'],
    [art('sparkle', '#e5397a'), 'למה רק לצפות?', 'כדי שהאחריות תישאר אצל הילדים. אם הגיעה אליכם הודעה מהמורה, שלחו אותה לילד בוואטסאפ, והוא יוסיף אותה.'],
    ...installSlide(),
  ];
  return [
    [MASCOT('g-mascot'), `${n ? `היי ${esc(n)}, ` : ''}אני תכנוני!`, `אני אעזור לך להתכונן למבחנים, לעבודות ולקריאת ספרים, צעד קטן כל יום. ככה זה עובד:`],
    [art('plus', '#2f6ff0'), 'מוסיפים אירוע', `לוחצים על ה-+ למטה ומדביקים את ההודעה מהמורה, או מצרפים צילום או קובץ. אני קורא אותה וממלא את הפרטים: מה, באיזה מקצוע ומתי.`],
    [art('sparkle', '#7552e6'), 'בונים תכנית', `לוחצים "בנה לי תכנית לימוד", ואני מחלק את החומר למשימות קטנות על פני הימים שנשארו. לפני מבחן אני תמיד משאיר יום לחזרה.`],
    [art('bell', '#0e8fb8'), 'רבע שעה בכל פעם', QH_TEXT(k?.grade)],
    [art('check', '#0fa08c'), 'מסמנים V', `כל יום מחכות לך המשימות בכרטיס "היום שלי". סיימת? מסמנים V וחוגגים! מחליקים את הכרטיס לצדדים כדי לראות מה יש מחר.`],
    [art('calendar', '#ee7d0e'), 'לוח שנה', `בלוח השנה רואים את כל החודש, עם המבחנים, ההגשות והחגים. אפשר גם להדפיס אותו.`],
    [art('moon', '#64748b'), 'ימים בלי לימוד', `יש יום שאי אפשר או שלא מתחשק ללמוד בו? חוג, טיול, יום הולדת? בטאב <b>לוח שנה</b> למטה מקישים על היום ובוחרים "ביום הזה אני לא ${G('לומד', 'לומדת')}". אני מסדר את התכנית מחדש בלי משימות ביום הזה, ומזהיר אם הוא קרוב מדי למבחן.`],
    [art('table', '#16a34a'), 'מערכת שעות', `בטאב "מערכת" ממלאים פעם אחת את מערכת השעות, ואז בכל ערב אני מזכיר מה יש מחר, כדי שיהיה קל לארוז את התיק.`],
    [art('bell', '#e5397a'), 'תזכורות', `בהגדרות מפעילים תזכורות ובוחרים שעה, ואני אזכיר לך מה מחכה לך היום.`],
    [art('key', '#c2410c'), 'קוד המשפחה', `${S.familyCode ? `קוד המשפחה שלך הוא <b dir="ltr">${esc(S.familyCode)}</b>. ` : ''}הוא מופיע במסך הבית. ההורים מתקינים את תכנוני בטלפון שלהם, בוחרים "אני הורה" ומקלידים את הקוד, ואז הם רואים את התכנית שלך. לחיצה על "שליחה" שולחת להם אותו בוואטסאפ.`],
    ...installSlide(),
  ];
}
function guide(p) {
  const slides = guideSlides();
  return `<section class="guide">
    <button class="btn link g-skip" data-act="guide-done">${p.again ? 'סגירה' : 'דילוג'}</button>
    <div class="g-track" id="g-track">${slides.map(([art, h, t], i) => `<article class="g-slide" data-i="${i}">${art}<h1>${h}</h1><div class="g-text">${t}</div></article>`).join('')}</div>
    <div class="g-dots">${slides.map((_, i) => `<i class="${i ? '' : 'on'}"></i>`).join('')}</div>
    <button class="btn big g-next" data-act="guide-next">הבא</button>
  </section>`;
}
function guideIndex() { const t = $('#g-track'); return t ? Math.round(Math.abs(t.scrollLeft) / t.clientWidth) : 0; }
function guideSync() {
  const t = $('#g-track'); if (!t) return;
  const i = guideIndex(), last = t.children.length - 1;
  document.querySelectorAll('.g-dots i').forEach((d, j) => d.classList.toggle('on', j === i));
  const b = $('.g-next'); if (b) { b.textContent = i >= last ? 'יאללה, מתחילים!' : 'הבא'; b.dataset.act = i >= last ? 'guide-done' : 'guide-next'; }
}
document.addEventListener('scroll', e => { if (e.target.id === 'g-track') guideSync(); }, true);

// ---------- family code, always one tap away ----------
const famText = () => `מצטרפים לתכנוני: https://tinyurl.com/tichnuni\nקוד המשפחה שלנו: ${S.familyCode}`;
const famCard = () => (S.familyCode ? `<section class="card fam-card">
    <div class="fam-row">${icon('key')}<div><span>קוד המשפחה שלכם</span><b dir="ltr">${esc(S.familyCode)}</b></div>
      <button class="btn small" data-act="fam">${icon('share')} שליחה</button></div>
    <p>${isParent() ? 'עם הקוד הזה נכנסים לתכנוני בטלפון נוסף, ורואים את התכניות של הילדים.' : 'עם הקוד הזה ההורים (ואחים) נכנסים לתכנוני בטלפון שלהם, ורואים את התכנית שלך. שלחו להם אותו.'}</p>
  </section>` : '');
function famSheet() {
  openSheet(`<h2>${icon('user')} קוד המשפחה</h2>
    <p class="sub">${isParent() ? 'ילדים שנרשמים עם הקוד הזה יופיעו אצלך.' : 'עם הקוד הזה ההורים והאחים מצטרפים למשפחה.'}</p>
    <div class="fam-big" dir="ltr">${esc(S.familyCode).split('').map(c => `<span>${c}</span>`).join('')}</div>
    <div class="row">
      <button class="btn" data-act="fam-copy">${icon('clip')} העתקה</button>
      ${navigator.share ? `<button class="btn ghost" data-act="fam-share">${icon('share')} שליחה</button>` : `<a class="btn ghost" href="https://wa.me/?text=${encodeURIComponent(famText())}" target="_blank" rel="noopener">${icon('share')} וואטסאפ</a>`}
    </div>`);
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
  const upcoming = evs.filter(e => e.date >= t0 && !e.closed);
  const past = evs.filter(e => e.date < t0 || e.closed).sort((a, b) => (a.date < b.date ? 1 : -1));
  if (!homeDay || homeDay < D.addDays(t0, -7)) homeDay = t0;
  const day = homeDay;
  const evDate = t => S.events[t.eventId]?.date || '9999';
  const todays = kidTasks(k).filter(t => t.date === day).sort((a, b) => (evDate(a) < evDate(b) ? -1 : evDate(a) > evDate(b) ? 1 : (a.ord ?? 0) - (b.ord ?? 0)));
  const openToday = todays.filter(t => !t.done);
  const firstEv = openToday.length > 1 ? S.events[openToday[0].eventId] : null;
  const miss = missed(k);
  const st = streak(k);
  const doneToday = todays.filter(t => t.done).length;
  const off = (k.blocked || []).includes(day);
  const rel = Math.abs(D.diffDays(t0, day)) <= 1 ? D.relDays(day) : '';
  const dayTitle = day === t0 ? (isParent() ? `היום של ${esc(k.name)}` : 'היום שלי') : rel ? rel : `יום ${D.DAYS[D.weekday(day)]}`;
  const dayEvents = evs.filter(e => e.date === day);

  // The three nearest events come first; the rest go below "today", by month.
  const NEAR = 3;
  const near = upcoming.slice(0, NEAR);
  const months = {};
  upcoming.slice(NEAR).forEach(e => (months[e.date.slice(0, 7)] ||= []).push(e));

  return `<header class="top">
      <div class="top-row"><h1>מה לפנינו?</h1>${st ? `<span class="streak" title="ימים ברצף">${icon('flame')}<b>${st}</b> ${st === 1 ? 'יום' : 'ימים'} ברצף</span>` : ''}</div>
      ${cheerLine()}${kidSwitcher(true)}
    </header>
    <div class="wrap">
      ${kidSwitcher(false)}
      ${near.length ? `<section class="month near"><h2>בקרוב</h2>${near.map(swipeCard).join('')}</section>` : `<section class="card empty">
        ${MASCOT('m-empty')}
        <h2>עוד אין אירועים</h2>
        <p>${isParent() ? 'כשהילד יוסיף מבחן, עבודה או ספר לקריאה, הם יופיעו כאן.' : 'יש מבחן, עבודה או ספר לקרוא? מוסיפים אותם, ואני אעזור לך לחלק את הלימוד.'}</p>
        ${isParent() ? '' : `<button class="btn" data-act="tab" data-v="add">${icon('plus')} הוסף אירוע</button>`}
      </section>`}
      <section class="card today" id="today-card">
        <div class="today-head">
          <button class="icon-btn day-nav" data-act="hday" data-v="-1" aria-label="יום קודם">${icon('right')}</button>
          <div class="day-title"><h2>${dayTitle}</h2><p class="sub">${D.fmtLong(day)} · ${hebDate(day)}</p></div>
          ${todays.length ? `<span class="ring" style="--p:${Math.round((doneToday / todays.length) * 100)}"><b>${doneToday}/${todays.length}</b></span>` : ''}
          <button class="icon-btn day-nav" data-act="hday" data-v="1" aria-label="יום הבא">${icon('left')}</button>
        </div>
        ${schoolLine(k, day, t0)}
        ${dayEvents.map(e => `<button class="day-ev" data-act="open-ev" data-id="${esc(e.id)}" style="--s:${subjectColor(k, e.subject)}">${icon(TYPES[e.type].icon)} ${day === t0 ? 'היום' : 'ביום הזה'}: <b>${esc(e.title)}</b></button>`).join('')}
        ${firstEv && new Set(openToday.map(t => t.eventId)).size > 1 ? `<p class="tip-today">${icon('sparkle')} כדאי להתחיל ב<b>${esc(firstEv.title)}</b>, כי ${{ test: 'המבחן', reading: 'הקריאה צריכה להסתיים', project: 'ההגשה', presentation: 'הפרזנטציה' }[firstEv.type]} ${D.relDays(firstEv.date)}.</p>` : ''}
        ${todays.length && day === t0 && !isParent() ? `<p class="qh">${icon('bell')} כל משימה היא רבע שעה. אחריה כדאי לקחת הפסקה, ואפשר לחזור למשימה נוספת בהמשך היום.</p>` : ''}
        ${todays.length ? todays.map(t => taskRow(t, true)).join('') :
          `<p class="rest">${off ? 'יום חופשי. תהנו!' : day !== t0 ? (day < t0 ? 'לא היו משימות ביום הזה.' : 'אין משימות ביום הזה.') : upcoming.some(e => e.planned) ? 'אין משימות להיום. זמן לנוח!' : isParent() ? 'אין משימות להיום.' : 'אין משימות להיום. כשתבנה תכנית לימוד, המשימות יופיעו כאן.'}</p>`}
        ${day !== t0 ? `<button class="btn link center" data-act="hday" data-v="0">חזרה להיום</button>` : `<p class="swipe-hint">אפשר להחליק כדי לראות את מחר</p>`}
      </section>
      ${miss.length ? `<section class="card missed">
        <h2>${icon('warn')} ${miss.length === 1 ? 'משימה אחת מחכה' : `${miss.length} משימות מחכות`} מהימים הקודמים</h2>
        ${!isParent() && S.dismissedMissed !== t0 ? `<p>לא הספקת? זה קורה! לפרוס את מה שנשאר על הימים הבאים?</p>
        <div class="row"><button class="btn" data-act="respread">כן, תפרוס מחדש</button><button class="btn ghost" data-act="keep-missed">אשלים בעצמי</button></div>` : ''}
        ${miss.map(t => taskRow(t)).join('')}
      </section>` : ''}
      ${Object.keys(months).length ? `<h2 class="later-h">עוד בהמשך</h2>` + Object.entries(months).map(([m, list]) => {
        const [y, mm] = m.split('-').map(Number);
        return `<section class="month"><h2>${D.MONTHS[mm - 1]} ${y !== new Date().getFullYear() ? y : ''}</h2>${list.map(swipeCard).join('')}</section>`;
      }).join('') : ''}
      ${!isParent() && ttEmpty(k) ? `<button class="card tt-nudge" data-act="tab" data-v="timetable">${icon('table')}<span><b>עוד לא מילאת מערכת שעות</b><small>כמה דקות, פעם אחת, ואז אזכיר מה יש מחר.</small></span>${icon('left')}</button>` : ''}
      ${famCard()}
      ${past.length ? `<details class="past"><summary>אירועים שעברו (${past.length})</summary>${past.map(swipeCard).join('')}</details>` : ''}
    </div>`;
}

// ---------- school timetable ----------
const TT_MAX = 9;
// Lessons that only appear in the timetable (no tests or projects for them).
const TT_EXTRA = [['חינוך גופני', '#16a34a'], ['אומנות', '#db2777'], ['מוזיקה', '#9333ea'], ['חינוך', '#0891b2'], ['ספרייה', '#a16207'], ['מחשבים', '#475569']];
const ttColor = (k, n) => (TT_EXTRA.find(x => x[0] === n) || [, subjectColor(k, n)])[1];
const ttOptions = k => [...subjects(k).filter(s => s[0] !== 'אחר'), ...TT_EXTRA.filter(x => !subjects(k).some(s => s[0] === x[0]))];
const ttDay = (k, wd) => (k.timetable?.[wd] || []);
function schoolLine(k, day, t0) {
  const next = D.addDays(day, 1), wd = D.weekday(next);
  if (wd > 5 || isSchoolOff(next)) return '';
  const list = [...new Set(ttDay(k, wd).filter(Boolean))];
  if (!list.length) return '';
  const who = isParent() ? `ל${esc(k.name)}` : 'לך';
  const when = day === t0 ? 'מחר' : `ביום ${D.DAYS[wd]}`;
  return `<button class="school-next" data-act="tab" data-v="timetable">${icon('bag')}<span><b>${when} יש ${who}:</b> ${list.map(n => `<i style="--s:${ttColor(k, n)}">${esc(n)}</i>`).join('')}</span></button>`;
}
const ttEmpty = k => ![0, 1, 2, 3, 4, 5].some(d => ttDay(k, d).some(Boolean));
function timetable(p = {}) {
  const k = kid();
  const head = `<header class="top"><h1>מערכת שעות</h1>${kidSwitcher(true)}</header>`;
  if (!k) return `${head}<div class="wrap">${kidSwitcher(false)}</div>`;
  const edit = !isParent();
  const days = [0, 1, 2, 3, 4, 5];
  const longest = Math.max(0, ...days.map(d => ttDay(k, d).length));
  if (!edit && !longest) return `${head}<div class="wrap">${kidSwitcher(false)}<section class="card empty">${MASCOT('m-empty')}<h2>עוד אין מערכת שעות</h2><p>כש${esc(k.name)} ימלא את מערכת השעות, היא תופיע כאן.</p></section></div>`;
  const rows = edit ? Math.min(TT_MAX, Math.max(6, longest + 1)) : longest;
  const t0 = D.today(), wd = D.weekday(t0);
  let grid = `<span class="tt-corner"></span>` + days.map(d => `<span class="tt-day ${d === wd ? 'now' : ''}">${D.DAYS_SHORT[d]}</span>`).join('');
  for (let i = 0; i < rows; i++) {
    grid += `<span class="tt-num">${i + 1}</span>` + days.map(d => {
      const n = ttDay(k, d)[i] || '';
      return `<button class="tt-cell ${n ? 'full' : ''} ${d === wd ? 'now' : ''}" ${n ? `style="--s:${ttColor(k, n)}"` : ''} ${edit ? `data-act="tt-cell" data-d="${d}" data-i="${i}"` : 'disabled'} aria-label="יום ${D.DAYS[d]}, שיעור ${i + 1}${n ? `: ${esc(n)}` : ''}">${n ? esc(n) : edit ? '+' : ''}</button>`;
    }).join('');
  }
  const intro = edit && (p.first || !longest) ? `<section class="card tt-intro">
      <h2>${icon('table')} ${p.first ? 'צעד ראשון: ' : ''}מערכת השעות</h2>
      <p>בואו נמלא את מערכת השעות של בית הספר. עושים את זה רק פעם אחת, ואז בכל יום אזכיר מה יש מחר, כדי שיהיה קל לארוז את התיק.</p>
      <ol>
        <li>לוחצים על המשבצת של השיעור הראשון ביום ראשון.</li>
        <li>בוחרים את המקצוע. אחרי כל בחירה אני עובר לבד לשיעור הבא.</li>
        <li>אין שיעור בשעה הזאת? בוחרים "אין שיעור". מקצוע שלא ברשימה? "+ מקצוע".</li>
        <li>בסוף היום לוחצים "סיימתי", ועוברים ליום הבא.</li>
      </ol>
      ${p.first ? `<button class="btn link" data-act="tab" data-v="home">אמלא אחר כך</button>` : ''}
    </section>` : '';
  return `${head}<div class="wrap">
    ${kidSwitcher(false)}
    ${intro}
    <section class="card tt-card"><div class="tt">${grid}</div></section>
    ${edit ? `<p class="hint center">${longest ? 'לוחצים על משבצת כדי לשנות אותה.' : 'לוחצים על משבצת ובוחרים מקצוע. אחרי כל בחירה עוברים לבד לשיעור הבא.'}</p>` : ''}
    ${edit && p.first && longest ? `<button class="btn big wide" data-act="tab" data-v="home">${icon('check')} סיימתי, למסך הבית</button>` : ''}
  </div>`;
}
function ttSheet(d, i) {
  const k = kid(), cur = ttDay(k, d)[i] || '';
  openSheet(`<h2>יום ${D.DAYS[d]} · שיעור ${i + 1}</h2>
    <div class="chips tt-pick">${ttOptions(k).map(([n, c]) => `<button type="button" class="chip" style="--s:${c}" data-act="tt-set" data-d="${d}" data-i="${i}" data-v="${esc(n)}" aria-pressed="${cur === n}">${esc(n)}</button>`).join('')}
      <button type="button" class="chip add" data-act="tt-new" data-d="${d}" data-i="${i}">${icon('plus')} מקצוע</button>
      <button type="button" class="chip" data-act="tt-set" data-d="${d}" data-i="${i}" data-v="" aria-pressed="${!cur}">אין שיעור</button></div>
    <div class="row"><button class="btn ghost" data-act="close">סיימתי</button></div>`);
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
const newEvent = date => ({ type: 'test', subject: '', title: '', date: date || '', pages: [], exercises: [], effort: 'M', hours: '', links: [], files: [], notes: '', message: '', items: [], words: [], tips: [], book: [] });
const sigOf = e => JSON.stringify([e.type, e.items, e.words, e.pages, e.exercises, e.topics, e.effort, e.hours]);
const typeDateLabel = t => (t === 'test' ? 'תאריך המבחן' : t === 'reading' ? 'עד מתי לקרוא?' : t === 'presentation' ? 'מתי מציגים?' : 'תאריך ההגשה');

function eventForm(p) {
  if (!draft || draft._for !== (p.id || 'new')) {
    draft = p.id ? structuredClone(S.events[p.id]) : newEvent(p.date);
    draft._for = p.id || 'new';
    // When editing, what's already chosen stays; new text only updates what to study.
    draft._t = p.id ? { type: 1, subject: 1, date: 1 } : (p.date ? { date: 1 } : {});
  }
  return `<header class="top slim"><div class="top-row">
      <button class="icon-btn" data-act="back" aria-label="חזרה">${icon('back')}</button>
      <h1>${p.id ? 'עריכת אירוע' : 'אירוע חדש'}</h1><span></span></div></header>
    <form class="wrap form" id="ev-form" onsubmit="return false">
      <section class="drop" id="drop">
        <h2>${icon('clip')} מה המורה שלחה?</h2>
        <p class="sub">מדביקים את ההודעה מהוואטסאפ או מ-Webtop, או מצרפים את הקובץ (PDF, וורד, צילום). אני אקרא ואבנה מזה את המשימות.</p>
        <textarea id="f-msg" data-f="message" rows="4" placeholder="לחיצה ארוכה כאן ← הדבק">${esc(draft.message || '')}</textarea>
        <div class="drop-btns">
          <button type="button" class="btn ghost" data-act="paste">${icon('file')} הדבקה</button>
          <label class="btn ghost file-pick">${icon('camera')} צילום או קובץ<input type="file" id="f-files" accept="image/*,application/pdf,.doc,.docx" multiple hidden></label>
        </div>
        <div id="f-filelist">${fileListHTML()}</div>
      </section>
      <div id="ev-details">${detailsHTML()}</div>
    </form>`;
}

function fileListHTML() {
  const items = (draft.files || []).map((f, i) => `<div class="file">
      ${f.mime.startsWith('image/') ? `<img data-file="${esc(f.id)}" alt="">` : `<span class="fi">${icon('file')}</span>`}
      <span>${esc(f.name)}</span>${f.reading ? `<small class="reading">קורא…</small>` : ''}${f.odd ? `<small class="odd">${icon('warn')} לא נראה קשור</small>` : ''}
      <button type="button" class="icon-btn" data-act="frm-del-file" data-v="${i}" aria-label="מחיקה">${icon('x')}</button></div>`).join('');
  const img = (draft.files || []).some(f => f.mime.startsWith('image/'));
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const hint = img && !(draft.message || '').trim() ? `<div class="ocr-tip">${icon('sparkle')}<div><b>יש טקסט בתמונה? אפשר להעתיק אותו, ואז אבין מה לעשות:</b>
      <ol>${ios ? '<li>פותחים את התמונה באפליקציית התמונות.</li><li>לוחצים לחיצה ארוכה על הטקסט, ואז "בחר הכל" ו"העתק".</li>'
        : '<li>פותחים את התמונה ב-Google Photos (או בגלריה).</li><li>לוחצים על Lens, ואז "טקסט", "בחירת הכל" ו"העתקה".</li>'}
      <li>חוזרים לכאן ולוחצים על "הדבקה".</li></ol></div></div>` : '';
  return (items ? `<div class="files">${items}</div>` : '') + hint;
}

function detailsHTML() {
  const k = kid();
  const e = draft;
  const subs = subjects(k);
  const isChunk = e.type === 'project' || e.type === 'presentation';
  const hasInput = !!((e.message || '').trim() || e.files?.length);
  const found = e.found;
  const units = buildUnits(e, k?.grade);
  const extras = [
    e.links?.length && `${e.links.length === 1 ? 'קישור אחד' : `${e.links.length} קישורים`}`,
    e.tips?.length && `${e.tips.length} טיפים מהמורה`,
    e.book?.length && `תרגול נוסף בספר`,
  ].filter(Boolean);
  const nLinks = units.reduce((s, u) => s + (u.links?.length || 0), 0);
  const understood = found && [found.type && TYPES[found.type].label, found.subject, found.date && `${D.DAYS[D.weekday(found.date)]} ${D.fmtShort(found.date)}`].filter(Boolean);
  const multi = draft.multi || [];
  if (multi.length) return `<section class="card multi">
      <div class="suggest">${MASCOT('m-sug')}<p><b>מצאתי כאן ${multi.length} אירועים!</b> אפשר להוסיף את כולם בבת אחת, ואחר כך להיכנס לכל אחד ולבנות לו תכנית.</p></div>
      <ul class="multi-l">${multi.map((m, i) => `<li><label><input type="checkbox" data-mi="${i}" ${m.on ? 'checked' : ''} ${m.date ? '' : 'disabled'}>
        <span style="--s:${subjectColor(k, m.subject)}"><b>${TYPES[m.type].label}${m.subject ? ' ב' + esc(m.subject) : ''}</b>
        <small>${m.date ? `יום ${D.DAYS[D.weekday(m.date)]} ${D.fmtShort(m.date)}` : `${D.fmtShort(m.pastDate)} · כבר עבר`}</small></span></label></li>`).join('')}</ul>
      <button class="btn big wide" data-act="multi-add">${icon('plus')} להוסיף את האירועים שסימנתי</button>
      <button class="btn link wide" data-act="multi-off">לא, זה אירוע אחד</button>
    </section>`;
  return `
    ${understood?.length ? `<div class="suggest">${MASCOT('m-sug')}<p><b>הבנתי:</b> ${understood.map(esc).join(' · ')}${nLinks ? ` · ${nLinks} קישורים שייכתי למשימות` : ''}. כדאי לבדוק שהכל נכון.</p></div>` : ''}
    ${e.pastDate && !e._t.date ? `<p class="warn">${icon('warn')}<span>התאריך בהודעה (${D.fmtShort(e.pastDate)}) כבר עבר. אולי זו הודעה ישנה? בחר${G('', 'י')} תאריך חדש למטה.</span></p>` : ''}
    <h2 class="form-h">פרטי האירוע</h2>
    <div class="fld"><span>מה זה?</span><div class="chips">${Object.entries(TYPES).map(([t, x]) => chip('fpick', 'type', t, `${icon(x.icon)}${x.label}`, e.type === t)).join('')}</div></div>
    <div class="fld"><span>מקצוע</span><div class="chips">${subs.map(([s, c]) => chip('fpick', 'subject', s, `<i class="sw" style="background:${c}"></i>${esc(s)}`, e.subject === s)).join('')}
      <button type="button" class="chip add" data-act="add-subject">${icon('plus')} מקצוע</button></div></div>
    <label class="fld"><span>${typeDateLabel(e.type)}</span><span class="date-wrap"><input type="date" data-f="date" value="${esc(e.date)}" min="${D.today()}" class="${e.date ? '' : 'empty'}"><span class="date-ph">בחר תאריך</span>${icon('calendar', 'date-ic')}</span></label>
    <label class="fld"><span>כותרת</span><input data-f="title" value="${esc(e.title)}" maxlength="60" placeholder="${esc(autoTitle(e))}"></label>
    ${e.type === 'reading' ? `<fieldset class="fld"><legend>איזה ספר ואילו עמודים?</legend><div class="mrow">
        <input data-f="pages.0.label" value="${esc(e.pages?.[0]?.label || '')}" placeholder="שם הספר">
        <label class="mini"><small>מעמוד</small><input data-f="pages.0.from" value="${esc(e.pages?.[0]?.from || '')}" inputmode="numeric" class="num"></label>
        <label class="mini"><small>עד עמוד</small><input data-f="pages.0.to" value="${esc(e.pages?.[0]?.to || '')}" inputmode="numeric" class="num"></label></div></fieldset>` : ''}
    ${isChunk ? partsHTML(e) : ''}
    ${isChunk && !e.items?.length ? `<div class="fld"><span>כמה זמן לדעתך ${e.type === 'presentation' ? 'תיקח ההכנה' : 'תיקח העבודה'}?</span>
      <div class="chips">${chip('fpick', 'effort', 'S', 'קצרה · שעה', e.effort === 'S')}${chip('fpick', 'effort', 'M', 'בינונית · שעתיים', e.effort === 'M')}${chip('fpick', 'effort', 'L', 'גדולה · 4 שעות', e.effort === 'L')}${chip('fpick', 'effort', 'C', 'אחר', e.effort === 'C')}</div>
      ${e.effort === 'C' ? `<label class="inline"><input data-f="hours" value="${esc(e.hours)}" inputmode="decimal" class="num"> שעות בסך הכל</label>` : ''}</div>` : ''}
    ${e.type === 'test' ? `<section class="fld plan-preview"><span>מה ללמוד</span>
      ${hasInput && (e.items?.length || e.words?.length || e.pages?.length || e.exercises?.length || e.topics?.length) ? (measure(e) ? `<ol class="units">${summarize(units).map(u => `<li>${unitBody(u)}</li>`).join('')}</ol>
        <small class="hint">${amountText(measure(e))} אפרוס אותם על פני הימים שנשארו עד המבחן, וביום שלפניו נעשה חזרה.</small>` : `<small class="hint rec">ככה אני ממליץ לחלק את חומרי הלימוד:</small><ol class="units">${units.map(u => `<li>${unitBody(u)}</li>`).join('')}</ol>
        <small class="hint">כל נושא הוא יחידת לימוד של רבע שעה, ובסוף יש יום חזרה. אחרי השמירה אפשר לשנות, למחוק ולהוסיף נושאים.</small>`) :
        `<small class="hint">${hasInput ? NO_MAT_FORM : `כשתדביק${G('', 'י')} את ההודעה או תצרפ${G('', 'י')} קובץ, אבנה מזה את רשימת המשימות.`}</small>`}
      </section>` : ''}
    ${extras.length ? `<p class="hint extras">${icon('sparkle')} מצאתי גם: ${extras.join(' · ')}. הכל יופיע בדף האירוע.</p>` : ''}
    <label class="fld"><span>הערות</span><textarea data-f="notes" rows="2" placeholder="משהו חשוב לזכור?">${esc(e.notes)}</textarea></label>
    <button class="btn big" data-act="ev-save">${draft.id ? 'שמירה' : 'שמור אירוע'}</button>`;
}

// Where days off are marked.
const OFF_HOW = () => `בטאב "לוח שנה" למטה מקישים על היום ובוחרים "ביום הזה אני לא ${G('לומד', 'לומדת')}"`;

// No material found for a test.
const NO_MAT = 'שימו לב, לא זיהיתי שיש למבחן הזה חומרי לימוד. רוצים להכניס אותם ידנית? אפשר גם מאוחר יותר, מדף המבחן. כשתכניסו חומרי לימוד, אעזור לכם לבנות תכנית לימוד.';
const NO_MAT_FORM = 'שימו לב, לא זיהיתי שיש למבחן הזה חומרי לימוד. אפשר להדביק כאן את רשימת הנושאים או העמודים, או לשמור עכשיו ולהוסיף אותם מאוחר יותר, מדף המבחן. כשתכניסו חומרי לימוד, אעזור לכם לבנות תכנית לימוד.';

// "21 עמודים ו-14 מילים." — countable material, in words.
function amountText(m) {
  const parts = [m.pages && (m.pages === 1 ? 'עמוד אחד' : `${m.pages} עמודים`), m.words && `${m.words} מילים`, m.exercises && `${m.exercises} תרגילים`].filter(Boolean);
  return parts.length ? `יש כאן ${parts.join(' ו-')}.` : '';
}

// A project's parts: found in the teacher's text, or written by the kid, one line a part.
function partsHTML(e) {
  const what = e.type === 'presentation' ? 'ההכנה' : 'העבודה';
  const parts = (e.items || []).filter(it => it.text);
  return `<section class="fld plan-preview"><span>חלקי ${what}</span>
    ${parts.length ? `<ol class="units">${parts.map(u => `<li>${unitBody(u)}</li>`).join('')}</ol>
      <small class="hint">כל חלק הוא יום עבודה. ביום שלפני ${e.type === 'presentation' ? 'ההצגה יש חזרה מול מישהו בבית' : 'ההגשה יש בדיקה אחרונה'}.</small>`
      : `<small class="hint">${(e.message || '').trim() || e.files?.length ? 'לא מצאתי חלקים בהודעה. ' : ''}אם ${what} מחולקת לחלקים (שקופיות, פרקים, שאלות), אפשר לכתוב אותם, וכל חלק יהיה יום עבודה. אחרת, בחר${G('', 'י')} למטה כמה זמן היא תיקח.</small>`}
    <button type="button" class="btn link" data-act="parts-edit">${icon('edit')} ${parts.length ? 'שינוי החלקים' : 'כתיבת החלקים'}</button>
  </section>`;
}

const linkHref = u => esc(/^https?:/i.test(u) ? u : 'https://' + u);
const linkName = l => l.label || (() => { try { return new URL(l.url).hostname.replace(/^www\./, ''); } catch { return 'קישור'; } })();
function unitBody(u, withLinks = false) {
  return `<span class="u-text">${esc(u.text)}</span>
    ${u.group ? `<small class="u-group">${esc(u.group)}</small>` : ''}
    ${withLinks && u.detail ? `<small class="u-detail">${esc(u.detail)}</small>` : ''}
    ${u.links?.length ? (withLinks ? `<span class="res">${u.links.map(l => `<a href="${linkHref(l.url)}" target="_blank" rel="noopener">${icon('link')}${esc(linkName(l))}</a>`).join('')}</span>` : `<small class="u-links">${icon('link')} ${u.links.length === 1 ? 'קישור' : u.links.length + ' קישורים'}</small>`) : ''}`;
}

function autoTitle(e) {
  if (e.type === 'reading') { const b = e.pages?.[0]?.label; return b ? `לקרוא את ${b}` : 'קריאת ספר'; }
  return e.subject ? `${TYPES[e.type].label} ב${e.subject}` : TYPES[e.type].label;
}

function analyzeDraft() {
  const k = kid();
  const text = [draft.message || '', ...(draft.files || []).map(f => f.text || '')].filter(x => x.trim()).join('\n\n');
  const a = analyze(text, { today: D.today(), extraSubjects: k?.subjects || [], links: (draft.files || []).flatMap(f => f.links || []) }) || {};
  draft.found = a;
  draft.multi = draft.id ? [] : splitEvents(text, { today: D.today(), extraSubjects: k?.subjects || [] })
    .map(m => ({ ...m, subject: fitSubject(k, m.subject, m.line), on: !!m.date }));
  const t = draft._t;
  if (a.type && !t.type) draft.type = a.type;
  if (a.subject) a.subject = fitSubject(k, a.subject, text);
  if (a.subject && !t.subject) {
    draft.subject = a.subject;
    if (!subjects(k).some(s => s[0] === a.subject)) { (k.subjects ||= []).push(a.subject); save(); }
  }
  if (a.date && !t.date) draft.date = a.date;
  draft.pastDate = a.pastDate || '';
  for (const key of ['items', 'words', 'links', 'tips', 'book', 'exercises']) if (!(key === 'items' && t.items)) draft[key] = a[key] || [];
  if (draft.type !== 'reading' || !t.pages) draft.pages = a.pages || [];
  if (text) draft.topics = [];
}

function rerenderDetails() {
  const d = $('#ev-details');
  if (!d) return;
  d.innerHTML = detailsHTML();
  $('#f-filelist').innerHTML = fileListHTML();
  afterRender();
}

async function addFiles(list) {
  collect();
  const fresh = [];
  for (const f of list) {
    const id = uid();
    const isImg = (f.type || '').startsWith('image/');
    const blob = isImg ? await shrinkImage(f) : f;
    if (!isImg && blob.size > 15e6) { toast(`${f.name || 'הקובץ'} גדול מדי`); continue; }
    await putFile(id, blob);
    const rec = { id, name: f.name || (isImg ? 'צילום מסך' : 'קובץ'), mime: isImg ? 'image/jpeg' : f.type || 'application/octet-stream', size: blob.size };
    const readable = /pdf|wordprocessingml/.test(rec.mime) || /\.(pdf|docx)$/i.test(rec.name);
    if (readable) rec.reading = true;
    draft.files.push(rec);
    fresh.push([rec, blob, readable]);
  }
  rerenderDetails();
  let read = 0, failed = 0, imgs = 0;
  for (const [rec, blob, readable] of fresh) {
    if (!readable) { if (rec.mime.startsWith('image/')) imgs++; continue; }
    const res = await extractFile(blob, rec.name, rec.mime);
    delete rec.reading;
    if (res?.text?.trim() || res?.links?.length) {
      rec.text = res.text.slice(0, 40000); rec.links = res.links; read++;
      // Nothing about studying in it? Probably the wrong file.
      const a = analyze(rec.text, { today: D.today(), extraSubjects: kid()?.subjects || [] }) || {};
      if (!(a.type || a.subject || a.items?.length || a.pages?.length || a.words?.length)) rec.odd = true;
    } else failed++;
  }
  const odd = fresh.some(([rec]) => rec.odd);
  if (read || failed) { analyzeDraft(); rerenderDetails(); }
  if (odd) toast('המממ... אני חושב שהעליתם קובץ לא נכון 🙂 בדקו שוב', 5000);
  else if (read) toast(read === 1 ? 'קראתי את הקובץ!' : 'קראתי את הקבצים!');
  else if (failed) toast('את הקובץ שמרתי, אבל לא הצלחתי לקרוא אותו');
  else if (imgs && !(draft.message || '').trim()) toast('את התמונה שמרתי');
  else toast(list.length === 1 ? 'הקובץ נוסף' : 'הקבצים נוספו');
}

function collect() {
  document.querySelectorAll('#ev-form [data-f]').forEach(el => {
    const path = el.dataset.f.split('.');
    let o = draft;
    for (let i = 0; i < path.length - 1; i++) o = o[path[i]] ||= (/^\d+$/.test(path[i + 1]) ? [] : {});
    const v = el.value.trim();
    if (path[0] === 'pages' && o[path.at(-1)] !== v) draft._t.pages = 1;
    o[path.at(-1)] = v;
  });
}

// ---------- event page ----------
let editPlan = false;
const linkify = text => esc(text).replace(/https?:\/\/[^\s<>"']+/g, u => `<a href="${u}" target="_blank" rel="noopener" dir="ltr">${u}</a>`);
function ensureUnits(e) {
  if (!e.units) { e.units = buildUnits(e, S.kids[e.kidId]?.grade); e._sig = sigOf(e); }
  return e.units;
}
const CLOSE_LABEL = { test: 'המבחן כבר היה', project: 'העבודה הוגשה', reading: 'סיימתי לקרוא', presentation: 'הפרזנטציה כבר הייתה' };
const CLOSE_WHY = { test: 'המבחן הוקדם או כבר היה?', project: 'הגשת לפני המועד?', reading: 'סיימת את הספר לפני הזמן?', presentation: 'הפרזנטציה הוקדמה או כבר הייתה?' };
const CLOSED_TEXT = e => ({ test: 'המבחן מאחוריך', project: 'העבודה הוגשה', reading: 'הספר נקרא', presentation: 'הפרזנטציה מאחוריך' }[e.type] + ` · ${D.fmtShort(e.closed)}`);
function eventPage(p) {
  const e = S.events[p.id];
  if (!e) return `<div class="wrap"><p>האירוע לא נמצא.</p><button class="btn" data-act="tab" data-v="home">למסך הבית</button></div>`;
  const k = kid();
  const col = subjectColor(k, e.subject);
  const tasks = kidTasks(k).filter(t => t.eventId === e.id).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.ord ?? 0) - (b.ord ?? 0)));
  const done = tasks.filter(t => t.done).length;
  const upcoming = e.date > D.today() && !e.closed;
  const canEdit = upcoming && !isParent();
  const editing = canEdit && (editPlan || !e.planned);
  const byDate = {};
  tasks.forEach(t => (byDate[t.date] ||= []).push(t));
  const mats = [
    ...(e.pages || []).filter(r => r.from || r.list).map(r => `<li>${icon('reading')}<span>${r.label && !r.list ? esc(r.label) + ' · ' : ''}עמ׳ <bdi dir="ltr">${r.list ? esc(r.list.join(', ')) : esc(r.from) + (r.to && r.to !== r.from ? '–' + esc(r.to) : '')}</bdi>${r.list && r.label ? ' ' + esc(r.label) : ''}</span></li>`),
    ...(e.exercises || []).filter(r => r.count).map(r => `<li>${icon('edit')}<span>${esc(r.count)} תרגילים${r.label ? ' · ' + esc(r.label) : ''}</span></li>`),
    ...((e.type === 'project' || e.type === 'presentation') && !e.items?.length ? [`<li>${icon('project')}<span>הערכת זמן: ${e.effort === 'C' ? esc(e.hours) + ' שעות' : { S: 'שעה', M: 'שעתיים', L: '4 שעות' }[e.effort]}</span></li>`] : []),
    ...(e.links || []).filter(l => l.url).map(l => `<li>${icon('link')}<a href="${linkHref(l.url)}" target="_blank" rel="noopener">${esc(linkName(l))}</a></li>`),
  ].join('');
  const files = (e.files || []).map(f => `<button class="file" data-act="open-file" data-id="${esc(f.id)}" data-mime="${esc(f.mime)}">
      ${f.mime.startsWith('image/') ? `<img data-file="${esc(f.id)}" alt="">` : `<span class="fi">${icon('file')}</span>`}<span>${esc(f.name)}</span></button>`).join('');
  const bookGroups = {};
  (e.book || []).forEach(b => (bookGroups[b.head || ''] ||= []).push(b));
  const planText = {
    test: `אחלק את המשימות על פני הימים שנשארו, ואשאיר את היום שלפני המבחן לחזרה.`,
    project: `אחלק את העבודה למשימות קצרות. אם יש מבחן קרוב יותר, הוא יקבל עדיפות. היום האחרון יוקדש לבדיקה שהכל מוכן.`,
    reading: `אחלק את העמודים למנות קטנות, כך שתסיים${G('', 'י')} בזמן בלי לחץ.`,
    presentation: `אחלק את ההכנה למשימות קצרות, ואשאיר את היום שלפני לחזרה מול מישהו בבית.`,
  }[e.type];
  const extracted = e.type === 'test' || e.items?.length;
  const units = e.planned || !extracted ? [] : makeUnits(e, k.grade).filter(u => u.kind === 'work');
  const amount = e.type === 'test' && !e.planned ? measure(e) : null;
  const noMat = e.type === 'test' && !makeUnits(e, k.grade).length;
  const preText = amount ? `${amountText(amount)} אפרוס אותם על פני הימים שנשארו עד המבחן, וביום שלפניו נעשה חזרה. כשתהיו מוכנים, לחצו על "בנה לי תכנית לימוד".`
    : e.type === 'test' ? 'ככה אני ממליץ לחלק את חומרי הלימוד. אפשר להוסיף, לשנות או למחוק נושאים. כשתסיימו, לחצו על הכפתור "בנה לי תכנית לימוד".'
    : 'אלה המשימות שחילצתי מהמידע. אתם יכולים להוסיף או לבטל משימות. כשתסיימו, לחצו על הכפתור "בנה לי תכנית לימוד".';
  return `<header class="top ev-top" style="--s:${col}"><div class="top-row">
      <button class="icon-btn" data-act="back" aria-label="חזרה">${icon('back')}</button>
      <span class="ev-type">${icon(TYPES[e.type].icon)} ${TYPES[e.type].label} · ${esc(e.subject)}</span>
      ${isParent() ? '<span></span>' : `<button class="icon-btn" data-act="edit-ev" data-id="${esc(e.id)}" aria-label="עריכה">${icon('edit')}</button>`}</div>
      <h1>${esc(e.title)}</h1>
      <p class="ev-when">${e.closed ? '' : `<b>${D.relDays(e.date)}</b> · `}${D.fmtLong(e.date)} · ${hebDate(e.date)}</p>
    </header>
    <div class="wrap">
      ${e.closed ? `<section class="card closed-card">${icon('check')}<div><b>${CLOSED_TEXT(e)}</b><small>${done ? `${done === 1 ? 'משימה אחת הושלמה' : done + ' משימות הושלמו'} בדרך. כל הכבוד!` : 'האירוע עבר לאירועים שעברו.'}</small></div>
        ${isParent() ? '' : `<button class="btn small ghost" data-act="ev-reopen" data-id="${esc(e.id)}">ביטול</button>`}</section>` : ''}
      <section class="card plan" ${e.closed && !tasks.length ? 'hidden' : ''}>
        <div class="plan-head"><h2>תכנית לימוד</h2>
          ${canEdit && e.planned && !noMat ? `<button class="btn small ${editPlan ? '' : 'ghost'}" data-act="edit-plan">${editPlan ? `${icon('check')} סיימתי` : `${icon('edit')} עריכה`}</button>` : ''}</div>
        ${noMat && upcoming ? (isParent() ? `<p class="rest">עוד אין חומרי לימוד למבחן הזה.</p>` : `<div class="no-mat">${MASCOT('m-sug')}<p>${NO_MAT}</p></div>
          <button class="btn big wide" data-act="edit-ev" data-id="${esc(e.id)}">${icon('edit')} להכניס חומרי לימוד</button>
          <button class="btn link wide" data-act="tab" data-v="home">אחר כך</button>`) : !e.planned ? (upcoming ? (isParent() ? `<p class="rest">עוד לא נבנתה תכנית.</p>` : `<p>${units.length ? preText : planText}</p>
          ${amount ? `<ul class="units">${summarize(units).map(u => `<li>${unitBody(u)}</li>`).join('')}</ul>` : units.length ? `<ol class="units edit">${units.map(u => unitRow(u, e, true)).join('')}</ol>
          <button class="btn link" data-act="unit-add" data-id="${esc(e.id)}">${icon('plus')} הוספת משימה</button>` : ''}
          <p class="qh">${icon('bell')} כל משימה היא רבע שעה. אחריה כדאי לקחת הפסקה.</p>
          <p class="qh">${icon('moon')} יש יום שאי אפשר ללמוד בו? ${OFF_HOW()}, ואסדר את התכנית מחדש.</p>
          <button class="btn big wide" data-act="build" data-id="${esc(e.id)}">${icon('sparkle')} בנה לי תכנית לימוד</button>`) : `<p class="rest">${e.closed ? 'התכנית נסגרה.' : 'האירוע כבר עבר.'}</p>`) : `
          <div class="plan-sum"><span class="bar big"><i style="width:${tasks.length ? Math.round((done / tasks.length) * 100) : 0}%"></i></span>
          <p><b>${done}</b> מתוך <b>${tasks.length}</b> משימות הושלמו</p></div>
          ${(e.warnings || []).map(w => `<p class="warn">${icon('warn')}<span>${esc(w)}</span></p>`).join('')}
          ${editing && e.type === 'test' ? `<p class="sub">הנושאים במבחן. אפשר לשנות, למחוק ולהוסיף, והתכנית תסתדר מחדש:</p><ol class="units edit">${ensureUnits(e).map(u => unitRow(u, e, true)).join('')}</ol>` : ''}
          ${Object.entries(byDate).map(([d, list]) => `<div class="pday ${d === D.today() ? 'is-today' : ''} ${d < D.today() ? 'is-past' : ''}"><h3>${Math.abs(D.diffDays(D.today(), d)) <= 1 ? D.relDays(d) + ' · ' : ''}יום ${D.DAYS[D.weekday(d)]} ${D.fmtShort(d)}</h3>${list.map(t => editing && !t.done && t.kind === 'work' && !t.items ? unitRow(t, e, false) : taskRow(t, false, true)).join('')}</div>`).join('')}
          ${editing ? `<button class="btn link" data-act="unit-add" data-id="${esc(e.id)}">${icon('plus')} הוספת משימה</button>` : ''}
          ${canEdit ? `<p class="qh">${icon('moon')} יש יום שאי אפשר ללמוד בו? ${OFF_HOW()}, ואסדר את התכנית מחדש.</p>` : ''}
          ${canEdit && !editing ? `<button class="btn big wide" data-act="plan-ok">${icon('check')} אישור</button>` : ''}`}
      </section>
      ${canEdit ? `<button class="btn ghost wide close-ev" data-act="ev-close" data-id="${esc(e.id)}">${icon('check')} ${CLOSE_LABEL[e.type]}</button>` : ''}
      ${e.tips?.length ? `<section class="card tips"><h2>${icon('sparkle')} טיפים מהמורה</h2><ul>${e.tips.map(t => `<li>${esc(t)}</li>`).join('')}</ul></section>` : ''}
      ${e.message || mats || files ? `<section class="card"><h2>חומרי לימוד</h2>
        ${mats ? `<ul class="mats">${mats}</ul>` : ''}
        ${files ? `<div class="files">${files}</div>` : ''}
        ${e.message ? `<details class="msg-d" ${e.message.length < 220 ? 'open' : ''}><summary>${icon('clip')} ההודעה מהמורה</summary><blockquote class="msg">${linkify(e.message)}</blockquote></details>` : ''}
      </section>` : ''}
      ${Object.keys(bookGroups).length ? `<section class="card"><details class="book-d"><summary><h2>${icon('reading')} תרגול נוסף בספר</h2></summary>
        <p class="sub">למי שרוצה להתאמן עוד. זה לא חלק מהתכנית.</p>
        ${Object.entries(bookGroups).map(([h, list]) => `${h ? `<h3>${esc(h)}</h3>` : ''}<ul class="book">${list.map(b => `<li><span>${esc(b.label)}</span><bdi dir="ltr">${b.from}–${b.to}</bdi></li>`).join('')}</ul>`).join('')}
      </details></section>` : ''}
      ${e.notes ? `<section class="card"><h2>הערות</h2><p class="notes">${esc(e.notes)}</p></section>` : ''}
      ${isParent() ? '' : `<button class="btn link danger wide" data-act="del-ev" data-id="${esc(e.id)}">${icon('trash')} מחיקת האירוע</button>`}
    </div>`;
}

// Everything the teacher published for an event, for the event page and the "materials" sheet.
function hasMaterials(e) { return !!(e.message || e.links?.length || e.files?.length || e.pages?.length || e.book?.length || e.tips?.length || e.items?.some(i => i.links?.length)); }
function materialsHTML(e) {
  const seen = new Set();
  const links = [...(e.links || []), ...(e.items || []).flatMap(i => i.links || [])].filter(l => l.url && !seen.has(l.url) && seen.add(l.url));
  const pages = (e.pages || []).filter(r => r.from || r.list).map(r => `<li>${icon('reading')}<span>${r.label && !r.list ? esc(r.label) + ' · ' : ''}עמ׳ <bdi dir="ltr">${r.list ? esc(r.list.join(', ')) : esc(r.from) + (r.to && r.to !== r.from ? '–' + esc(r.to) : '')}</bdi>${r.list && r.label ? ' ' + esc(r.label) : ''}</span></li>`);
  const files = (e.files || []).map(f => `<button class="file" data-act="open-file" data-id="${esc(f.id)}" data-mime="${esc(f.mime)}">${f.mime.startsWith('image/') ? `<img data-file="${esc(f.id)}" alt="">` : `<span class="fi">${icon('file')}</span>`}<span>${esc(f.name)}</span></button>`).join('');
  const bookGroups = {};
  (e.book || []).forEach(b => (bookGroups[b.head || ''] ||= []).push(b));
  return `${links.length ? `<h3>${icon('link')} קישורים לתרגול</h3><ul class="mats">${links.map(l => `<li>${icon('link')}<a href="${linkHref(l.url)}" target="_blank" rel="noopener">${esc(linkName(l))}</a></li>`).join('')}</ul>` : ''}
    ${pages.length ? `<h3>${icon('reading')} עמודים</h3><ul class="mats">${pages.join('')}</ul>` : ''}
    ${Object.keys(bookGroups).length ? `<h3>${icon('reading')} תרגול בספר</h3>${Object.entries(bookGroups).map(([h, list]) => `${h ? `<h4>${esc(h)}</h4>` : ''}<ul class="book">${list.map(b => `<li><span>${esc(b.label)}</span><bdi dir="ltr">${b.from}–${b.to}</bdi></li>`).join('')}</ul>`).join('')}` : ''}
    ${files ? `<h3>${icon('file')} קבצים</h3><div class="files">${files}</div>` : ''}
    ${e.tips?.length ? `<h3>${icon('sparkle')} טיפים מהמורה</h3><ul class="tips-l">${e.tips.map(t => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}
    ${e.message ? `<details class="msg-d"><summary>${icon('clip')} ההודעה מהמורה</summary><blockquote class="msg">${linkify(e.message)}</blockquote></details>` : ''}`;
}

// One editable session: rename / delete.
function unitRow(u, e, li) {
  const key = esc(String(u.seq ?? u.key));
  const body = `<span class="t-body">${unitBody(u)}</span>
    <span class="u-acts"><button type="button" class="icon-btn" data-act="unit-edit" data-id="${esc(e.id)}" data-k="${key}" aria-label="שינוי">${icon('edit')}</button>
    <button type="button" class="icon-btn" data-act="unit-del" data-id="${esc(e.id)}" data-k="${key}" aria-label="מחיקה">${icon('trash')}</button></span>`;
  return li ? `<li class="urow">${body}</li>` : `<div class="task urow">${body}</div>`;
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
      <section class="card">
        <h2>${icon('user')} המשפחה</h2>
        <p class="sub">קוד המשפחה נמצא במסך הבית, בכרטיס "קוד המשפחה שלכם".</p>
        <p class="note">${isParent() ? 'ילדים שנרשמים עם הקוד הזה יופיעו אצלך.' : 'ההורים, והאחים שלך, נכנסים עם הקוד הזה.'}</p>
        <p class="sync-st st-${sync.status.state}">${{ ok: `${icon('check')} מסונכרן`, connecting: 'מתחבר…', offline: 'אין אינטרנט כרגע. השינויים יישלחו כשיחזור.', error: `${icon('warn')} אין חיבור לשרת כרגע`, off: '' }[sync.status.state]}</p>
        ${isParent() ? '' : `<button class="btn link" data-act="join-family">יש לאחים קוד משפחה אחר? מצטרפים אליו</button>`}
      </section>
      ${!isParent() && k ? `<section class="card form">
        <h2>הפרטים שלי</h2>
        <label class="fld"><span>שם</span><input id="s-name" value="${esc(k.name)}" maxlength="20"></label>
        <div class="fld"><span>אני</span><div class="chips">${chip('kset', 'gender', 'm', 'בן', k.gender === 'm')}${chip('kset', 'gender', 'f', 'בת', k.gender === 'f')}</div></div>
        <div class="fld"><span>כיתה</span><div class="chips">${GRADES.map(([g, l]) => chip('kset', 'grade', g, l, k.grade === g)).join('')}</div>
          <small class="hint">כל משימה היא רבע שעה, ואחריה הפסקה. כלל אצבע לכיתה ${GRADES.find(x => x[0] === k.grade)?.[1]}: ${SESSIONS_TIP[k.grade] || SESSIONS_TIP[4]}.</small></div>
        <div class="fld"><span>הצבע שלי</span><div class="chips">${Object.entries(THEMES).map(([key, t]) => chip('kset', 'theme', key, `<i class="sw" style="background:${t.c}"></i>${t.name}`, k.theme === key)).join('')}</div></div>
      </section>
      <section class="card form">
        <h2>${icon('bell')} תזכורות</h2>
        <label class="fld inline-fld"><span>תזכורת יומית בשעה</span><input type="time" id="s-rem" value="${esc(k.reminder || '16:00')}"></label>
        <label class="switch"><input type="checkbox" id="s-eve" ${k.evening !== false ? 'checked' : ''}><span>תזכורת נוספת ב-19:30, רק אם עוד לא סימנתי V</span></label>
        ${pushBlock(k)}
      </section>
      <section class="card">
        <h2>${icon('moon')} הימים החופשיים שלי</h2>
        ${offDays.length ? `<div class="chips">${offDays.map(d => `<button class="chip" data-act="toggle-off" data-d="${d}" aria-pressed="true">${D.DAYS_SHORT[D.weekday(d)]} ${D.fmtShort(d)} ${icon('x')}</button>`).join('')}</div>` : `<p class="rest">אין ימים חופשיים מסומנים.</p>`}
        <p class="note">מסמנים יום חופשי ${OFF_HOW()}.</p>
      </section>` : ''}
      <section class="card">
        <h2>${icon('sparkle')} איך משתמשים בתכנוני?</h2>
        <p class="note">הסבר קצר על כל מה שאפשר לעשות באפליקציה.</p>
        <button class="btn ghost" data-act="guide-open">להסבר</button>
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
      <p class="credit">תוכנן ונבנה ע״י יאיר ואילת פוזניאק</p>
      <p class="ver">${APP_NAME} · גרסה ${APP_VERSION}</p>
    </div>`;
}

function pushBlock(k) {
  const sup = sync.pushSupport();
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (sync.pushOn(k.id)) return `<p class="note ok-note">${icon('check')} התזכורות פועלות בטלפון הזה.</p>`;
  if (sup === 'unsupported') return `<p class="note">${ios && !standalone ? 'באייפון, תזכורות עובדות רק אחרי שמתקינים את האפליקציה למסך הבית (בתחתית העמוד מוסבר איך). אחרי ההתקנה פותחים אותה מהאייקון וחוזרים לכאן.' : 'הדפדפן הזה לא תומך בתזכורות. נסו לפתוח את האפליקציה ב-Chrome או להתקין אותה.'}</p>`;
  if (sup === 'denied') return `<p class="note">התזכורות חסומות בטלפון הזה. כדי לאפשר אותן, נכנסים להגדרות הטלפון ← התראות ← ${APP_NAME}, ומאשרים.</p>`;
  return `<button class="btn" data-act="push-on">${icon('bell')} הפעלת תזכורות בטלפון הזה</button>`;
}

// ---------- sheet, toast, confetti, sound ----------
function openSheet(html) {
  const s = $('#sheet');
  s.querySelector('.sheet-body').innerHTML = html;
  s.classList.add('open');
  s.setAttribute('aria-hidden', 'false');
  afterRender();
}
function closeSheet() { const s = $('#sheet'); s.classList.remove('open'); s.setAttribute('aria-hidden', 'true'); resetSwipes(); if (renderLater) { renderLater = false; render(); } }
let confirmFn = null;
function confirmSheet(title, text, ok, fn, danger = false) {
  confirmFn = fn;
  openSheet(`<h2>${title}</h2>${text ? `<div class="confirm-text">${text}</div>` : ''}<div class="row"><button class="btn ${danger ? 'danger-btn' : ''}" data-act="confirm-ok">${ok}</button><button class="btn ghost" data-act="close">ביטול</button></div>`);
}

let toastTimer;
function toast(text, ms = 2600) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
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
  tab: el => { draft = null; if (el.dataset.v === 'home') homeDay = null; if (el.dataset.v === 'add') go('eventForm', {}); else go(el.dataset.v); },
  'guide-next': () => { const t = $('#g-track'); t.children[Math.min(guideIndex() + 1, t.children.length - 1)].scrollIntoView({ behavior: reduced() ? 'auto' : 'smooth', inline: 'start', block: 'nearest' }); window.scrollTo(0, 0); },
  'guide-done': () => {
    if (view.p.intro) { S.introSeen = 1; save(); go('welcome', {}, true); return; }
    if (view.p.again) history.back(); else go('home', {}, true);
  },
  'guide-open': () => go('guide', { again: 1 }),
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
  'onb-kid-save': async el => {
    const name = $('#f-name').value.trim();
    if (!name) { toast('רגע, מה השם שלך?'); $('#f-name').focus(); return; }
    const code = $('#f-code')?.value.trim();
    if (code && !/^\d{6}$/.test(code)) { toast('קוד משפחה הוא 6 ספרות'); return; }
    el.disabled = true;
    if (code && await sync.familyExists(code) === false) { el.disabled = false; toast('לא מצאתי משפחה עם הקוד הזה. כדאי לבדוק אותו שוב.'); return; }
    if (!S.familyCode && !code) {
      let c = newFamilyCode();
      for (let i = 0; i < 5 && await sync.familyExists(c); i++) c = newFamilyCode();
      S.familyCode = c;
    } else S.familyCode ||= code;
    const id = uid();
    S.kids[id] = { id, name, gender: draft.gender, grade: draft.grade, theme: draft.theme, reminder: '16:00', evening: true, blocked: [], subjects: [] };
    S.me = { role: 'kid', kidId: id };
    save(); draft = null;
    sync.markMine(id); sync.start();
    splash(true);
    go('timetable', { first: 1 }, true);
  },
  'onb-parent-save': async () => {
    const name = $('#f-name').value.trim();
    const code = $('#f-code').value.trim();
    if (!name) { toast('מה השם שלך?'); return; }
    if (!/^\d{6}$/.test(code)) { toast('קוד משפחה הוא 6 ספרות'); return; }
    if (S.familyCode && S.familyCode !== code && Object.keys(S.kids).length) { toast('הקוד לא תואם למשפחה במכשיר הזה'); return; }
    if (await sync.familyExists(code) === false) { toast('לא מצאתי משפחה עם הקוד הזה. הקוד מופיע בהגדרות אצל הילד.'); return; }
    S.familyCode = code;
    const id = uid();
    S.parents.push({ id, name });
    S.me = { role: 'parent', parentId: id, name };
    save(); sync.start();
    splash(true);
    go(startView(), {}, true);
  },
  switch: el => {
    const { role, id } = el.dataset;
    if (role === 'parent' && !S.parents.some(p => p.id === id)) return;
    S.me = role === 'kid' ? { role, kidId: id } : { role, parentId: id, name: S.parents.find(p => p.id === id)?.name };
    save(); if (role === 'kid') sync.markMine(id);
    splash(true); go(startView(), {}, true);
  },
  'add-user': () => { S.me = null; save(); draft = null; go('welcome', {}, true); },
  wipe: () => confirmSheet('למחוק הכל?', '<p>כל האירועים, התכניות והמשתמשים במכשיר הזה יימחקו.</p>', 'כן, למחוק', () => { reset(); location.reload(); }, true),
  kid: el => { viewKid = el.dataset.v; render(); },
  'open-ev': el => { closeSheet(); editPlan = false; go('eventPage', { id: el.dataset.id }); },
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
    draft._t[k] = 1;
    if (k === 'type' && v === 'reading' && !draft.pages?.length) draft.pages = [{ label: '', from: '', to: '' }];
    rerenderDetails();
  },
  'frm-del-file': el => {
    collect();
    const [f] = draft.files.splice(Number(el.dataset.v), 1);
    if (f && !S.events[draft.id]?.files?.some(x => x.id === f.id)) delFile(f.id);
    analyzeDraft();
    rerenderDetails();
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
        draft.message = ta.value; analyzeAndShow();
        if (imgs.length) await addFiles(imgs);
        return;
      }
      const txt = await navigator.clipboard.readText();
      ta.value = (ta.value ? ta.value + '\n' : '') + txt;
      draft.message = ta.value; analyzeAndShow();
    } catch {
      ta.focus();
      toast('לחיצה ארוכה בתיבה ואז "הדבק"');
    }
  },
  'tt-new': el => {
    openSheet(`<h2>מקצוע חדש</h2><label class="fld"><span>שם המקצוע</span><input id="new-sub" maxlength="20" placeholder="למשל: רובוטיקה"></label>
      <div class="row"><button class="btn" data-act="tt-new-save" data-d="${el.dataset.d}" data-i="${el.dataset.i}">הוספה</button><button class="btn ghost" data-act="close">ביטול</button></div>`);
    setTimeout(() => $('#new-sub')?.focus(), 250);
  },
  'tt-new-save': el => {
    const n = $('#new-sub').value.trim();
    if (!n) return;
    const k = kid();
    if (!ttOptions(k).some(s => s[0] === n)) (k.subjects ||= []).push(n);
    el.dataset.v = n;
    actions['tt-set'](el);
  },
  'tt-cell': el => ttSheet(Number(el.dataset.d), Number(el.dataset.i)),
  'tt-set': el => {
    const k = kid(), d = Number(el.dataset.d), i = Number(el.dataset.i);
    k.timetable ||= {};
    const list = [...ttDay(k, d)];
    while (list.length <= i) list.push('');
    list[i] = el.dataset.v;
    while (list.length && !list[list.length - 1]) list.pop();
    k.timetable[d] = list;
    save(); render();
    if (el.dataset.v && i + 1 < TT_MAX) ttSheet(d, i + 1); else closeSheet();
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
    draft.subject = n; draft._t.subject = 1;
    save(); closeSheet(); rerenderDetails();
  },
  'ev-save': () => {
    collect();
    const k = kid();
    const e = draft;
    if (e.files?.some(f => f.reading)) { toast('רגע, אני עוד קורא את הקובץ…'); return; }
    if (!e.subject && e.type !== 'reading') { toast('באיזה מקצוע?'); document.querySelector('[data-k="subject"]')?.scrollIntoView({ block: 'center' }); return; }
    if (!e.date) { toast('צריך לבחור תאריך'); $('[data-f="date"]')?.focus(); return; }
    e.title = e.title || autoTitle(e);
    e.subject ||= 'קריאה';
    e.pages = (e.pages || []).filter(r => r.from || r.to || r.label || r.list);
    e.links = (e.links || []).filter(r => r.url);
    const isNew = !e.id;
    if (isNew) { e.id = uid(); e.kidId = k.id; e.created = Date.now(); e.planned = false; }
    const sig = sigOf(e);
    if (!e.units || e._sig !== sig) { e.units = buildUnits(e, k.grade); e._sig = sig; }
    delete e._for; delete e._t; delete e.found;
    const prev = S.events[e.id];
    S.events[e.id] = e;
    if (prev) (prev.files || []).filter(f => !e.files.some(x => x.id === f.id)).forEach(dropFile);
    if (e.planned) replan(k); else save();
    shareFiles();
    draft = null;
    toast(isNew ? 'האירוע נשמר!' : 'השינויים נשמרו');
    go('eventPage', { id: e.id }, true);
  },
  mats: el => {
    const e = S.events[el.dataset.id];
    if (!e) return;
    openSheet(`<h2>${icon('clip')} החומרים ל${esc(e.title)}</h2><div class="mats-sheet">${materialsHTML(e)}</div><div class="row"><button class="btn ghost" data-act="close">סגירה</button></div>`);
  },
  'edit-plan': () => { editPlan = !editPlan; render(); },
  hday: el => moveDay(Number(el.dataset.v)),
  'plan-ok': () => { editPlan = false; go('home', {}, true); depth = 0; toast('התכנית שמורה! המשימות של היום מחכות כאן'); },
  'unit-edit': el => {
    const e = S.events[el.dataset.id];
    const u = ensureUnits(e).find(x => String(x.key) === el.dataset.k);
    if (!u) return;
    openSheet(`<h2>שינוי משימה</h2><label class="fld"><span>מה צריך לעשות?</span><textarea id="u-text" rows="3" maxlength="160">${esc(u.text)}</textarea></label>
      <div class="row"><button class="btn" data-act="unit-save" data-id="${esc(e.id)}" data-k="${esc(String(u.key))}">שמירה</button><button class="btn ghost" data-act="close">ביטול</button></div>`);
    setTimeout(() => $('#u-text')?.focus(), 250);
  },
  'unit-add': el => {
    openSheet(`<h2>משימה חדשה</h2><label class="fld"><span>מה צריך לעשות?</span><textarea id="u-text" rows="3" maxlength="160" placeholder="למשל: לפתור את דף העבודה"></textarea></label>
      <div class="row"><button class="btn" data-act="unit-save" data-id="${esc(el.dataset.id)}">הוספה</button><button class="btn ghost" data-act="close">ביטול</button></div>`);
    setTimeout(() => $('#u-text')?.focus(), 250);
  },
  'unit-save': el => {
    const text = $('#u-text').value.trim();
    if (!text) return;
    const e = S.events[el.dataset.id];
    const units = ensureUnits(e);
    if (el.dataset.k) {
      const u = units.find(x => String(x.key) === el.dataset.k);
      if (u) { u.text = text; const t = S.tasks[`${e.id}:${u.key}`]; if (t) t.text = text; }
    } else units.push({ key: 'a' + Date.now().toString(36), text });
    closeSheet();
    if (e.planned) replan(kid()); else save();
    render();
    toast(el.dataset.k ? 'עודכן' : 'המשימה נוספה');
  },
  'unit-del': el => {
    const e = S.events[el.dataset.id];
    const units = ensureUnits(e);
    if (units.length <= 1) { toast('צריך להשאיר לפחות משימה אחת'); return; }
    const i = units.findIndex(x => String(x.key) === el.dataset.k);
    if (i < 0) return;
    const [u] = units.splice(i, 1);
    delete S.tasks[`${e.id}:${u.key}`];
    if (e.planned) replan(kid()); else save();
    render();
    toast('המשימה נמחקה');
  },
  'ev-close': el => {
    const e = S.events[el.dataset.id];
    const left = Object.values(S.tasks).filter(t => t.eventId === e.id && !t.done).length;
    confirmSheet(`${icon('check')} ${CLOSE_LABEL[e.type]}?`, `<p><b>${esc(e.title)}</b></p><p>${CLOSE_WHY[e.type]}${left ? ` ${left === 1 ? 'המשימה שנשארה תימחק' : `${left} המשימות שנשארו יימחקו`} מהתכנית,` : ''} והאירוע יעבור לאירועים שעברו. אפשר לבטל את זה מדף האירוע.</p>`, 'כן, סיימנו', () => {
      e.closed = D.today();
      replan(kid());
      confetti(true); chime(true);
      toast(e.type === 'test' ? 'בהצלחה! 🍀' : 'כל הכבוד! 🎉');
      go('home', {}, true);
    });
  },
  'ev-reopen': el => {
    const e = S.events[el.dataset.id];
    delete e.closed;
    replan(kid());
    render();
    toast(e.date > D.today() ? 'האירוע חזר לרשימה, עם התכנית שלו' : 'האירוע חזר לרשימה');
  },
  'del-ev': el => {
    const e = S.events[el.dataset.id];
    const doneN = Object.values(S.tasks).filter(t => t.eventId === e.id && t.done).length;
    confirmSheet(`${icon('trash')} למחוק את האירוע?`, `<p><b>${esc(e.title)}</b> · ${D.fmtShort(e.date)}</p><p>האירוע וכל תכנית הלימוד שלו יימחקו${doneN ? `, כולל ${doneN === 1 ? 'משימה אחת' : doneN + ' משימות'} שכבר ${G('סימנת', 'סימנת')}` : ''}. אי אפשר לבטל את זה.</p>`, 'כן, למחוק', () => {
      const k = kid();
      (e.files || []).forEach(dropFile);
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
    toast(first ? `התכנית מוכנה! ${n} משימות עד ${D.relDays(e.date) === 'מחר' ? 'מחר' : D.fmtShort(e.date)}` : 'התכנית סודרה מחדש');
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
  fam: () => famSheet(),
  'multi-off': () => { collect(); draft.multi = []; rerenderDetails(); },
  'multi-add': () => {
    collect();
    const k = kid();
    const picked = (draft.multi || []).filter((m, i) => m.date && $(`[data-mi="${i}"]`)?.checked);
    if (!picked.length) { toast('לא סימנת אף אירוע'); return; }
    for (const m of picked) {
      if (m.subject && !subjects(k).some(x => x[0] === m.subject)) (k.subjects ||= []).push(m.subject);
      const e = { ...newEvent(m.date), type: m.type, subject: m.subject || 'אחר', message: draft.message || '', id: uid(), kidId: k.id, created: Date.now(), planned: false };
      e.title = autoTitle(e);
      e.units = buildUnits(e, k.grade); e._sig = sigOf(e);
      S.events[e.id] = e;
    }
    (draft.files || []).forEach(f => delFile(f.id));
    save(); draft = null;
    toast(`נוספו ${picked.length} אירועים! כשיגיעו חומרי הלימוד, מוסיפים אותם בדף של כל מבחן`, 4500);
    go('home', {}, true);
  },
  'parts-edit': () => {
    collect();
    const txt = (draft.items || []).map(it => it.text).join('\n');
    openSheet(`<h2>${icon('edit')} חלקי ${draft.type === 'presentation' ? 'ההכנה' : 'העבודה'}</h2>
      <p class="sub">שורה לכל חלק. כל חלק יהיה יום עבודה.</p>
      <textarea id="parts-text" rows="7" placeholder="שקופית 1: היכרות&#10;שקופית 2: ...">${esc(txt)}</textarea>
      <div class="row"><button class="btn" data-act="parts-save">שמירה</button><button class="btn ghost" data-act="close">ביטול</button></div>`);
    setTimeout(() => $('#parts-text')?.focus(), 250);
  },
  'parts-save': () => {
    const old = Object.fromEntries((draft.items || []).map(it => [it.text, it]));
    draft.items = $('#parts-text').value.split('\n').map(x => x.replace(/^\s*(?:[*\-•·]|\d{1,2}[.)])\s*/, '').trim()).filter(Boolean).slice(0, 20).map(t => old[t] || { text: t });
    draft._t.items = 1;
    closeSheet();
    rerenderDetails();
  },
  'fam-copy': async () => {
    try { await navigator.clipboard.writeText(S.familyCode); toast('הקוד הועתק!'); }
    catch { toast(`הקוד: ${S.familyCode}`); }
  },
  'fam-share': async () => { try { await navigator.share({ title: 'תכנוני', text: famText() }); } catch { /* cancelled */ } },
  'push-on': async el => {
    el.disabled = true; el.textContent = 'רגע…';
    const r = await sync.enablePush(kid().id);
    toast({ ok: 'מעולה! התזכורות פועלות 🔔', denied: 'לא אישרת התראות. אפשר לשנות את זה בהגדרות הטלפון.', unsupported: 'הטלפון הזה לא תומך בתזכורות', error: 'משהו לא הצליח. נסו שוב בעוד רגע.' }[r], 3500);
    render();
  },
  restore: () => openSheet(`<h2>כניסה עם קוד המשפחה</h2><p class="sub">הקוד מופיע בהגדרות, בטלפון שבו כבר נרשמתם.</p>
    <label class="fld"><span>קוד משפחה</span><input id="r-code" inputmode="numeric" maxlength="6" placeholder="6 ספרות"></label>
    <div class="row"><button class="btn" data-act="restore-go">המשך</button><button class="btn ghost" data-act="close">ביטול</button></div>`),
  'restore-go': async el => {
    const code = $('#r-code').value.trim();
    if (!/^\d{6}$/.test(code)) { toast('קוד משפחה הוא 6 ספרות'); return; }
    el.disabled = true;
    const ok = await sync.familyExists(code);
    el.disabled = false;
    if (ok === null) { toast('צריך אינטרנט כדי להיכנס עם קוד'); return; }
    if (!ok) { toast('לא מצאתי משפחה עם הקוד הזה'); return; }
    closeSheet();
    await sync.joinFamily(code);
    toast('מצאתי! בחרו את השם שלכם ברשימה', 3500);
    render();
  },
  'join-family': () => openSheet(`<h2>הצטרפות למשפחה</h2><p class="sub">כשכל הילדים באותה משפחה, ההורים רואים את כולם עם קוד אחד. מקלידים את הקוד שמופיע במסך הבית אצל אח או אחות.</p>
    <label class="fld"><span>קוד המשפחה שלהם</span><input id="j-code" inputmode="numeric" maxlength="6" placeholder="6 ספרות"></label>
    <div class="row"><button class="btn" data-act="join-go">הצטרפות</button><button class="btn ghost" data-act="close">ביטול</button></div>`),
  'join-go': async el => {
    const code = $('#j-code').value.trim();
    if (!/^\d{6}$/.test(code)) { toast('קוד משפחה הוא 6 ספרות'); return; }
    if (code === S.familyCode) { toast('זה כבר הקוד שלך'); return; }
    el.disabled = true;
    const ok = await sync.familyExists(code);
    el.disabled = false;
    if (ok === null) { toast('צריך אינטרנט כדי להצטרף'); return; }
    if (!ok) { toast('לא מצאתי משפחה עם הקוד הזה'); return; }
    closeSheet();
    await sync.joinFamily(code);
    toast('הצטרפת! מעכשיו זה קוד המשפחה שלך', 3500);
    render();
  },
  'copy-link': async () => {
    try { await navigator.clipboard.writeText('https://tinyurl.com/tichnuni'); toast('הקישור הועתק. אפשר להדביק בוואטסאפ!'); }
    catch { toast('לא הצלחתי להעתיק. הקישור: tinyurl.com/tichnuni'); }
  },
  install: async () => {
    if (!installEvt) return;
    installEvt.prompt();
    const c = await installEvt.userChoice;
    installEvt = null;
    if (view.name !== 'guide') { render(); return; }
    document.querySelectorAll('.g-install').forEach(el => { el.innerHTML = c.outcome === 'accepted' ? `<p class="ok-note">${icon('check')} מותקן! מעכשיו פותחים את תכנוני מהאייקון.</p>` : installSteps(); });
  },
  'open-file': async el => {
    const b = await fileBlob(el.dataset.id, true);
    if (!b) { toast(fileRec(el.dataset.id)?.cloud ? 'לא הצלחתי להוריד את הקובץ. כדאי לבדוק את החיבור לאינטרנט.' : 'הקובץ עוד לא עלה לשרת. הוא יעלה כשהטלפון שצירף אותו יתחבר לאינטרנט.'); return; }
    const url = URL.createObjectURL(b);
    if (el.dataset.mime.startsWith('image/')) openSheet(`<img class="full" src="${url}" alt="">`);
    else { const a = document.createElement('a'); a.href = url; a.target = '_blank'; a.rel = 'noopener'; a.click(); }
  },
};

// ---------- swipe to delete ----------
let sw = null, swipedAt = 0;
function resetSwipes() {
  document.querySelectorAll('.swipe.open, .swipe.dragging').forEach(w => {
    w.classList.remove('open', 'dragging', 'left', 'right');
    const c = w.querySelector('.ev'); if (c) c.style.transform = '';
  });
}
document.addEventListener('pointerdown', e => {
  const w = e.target.closest('.swipe');
  if (!w || (e.pointerType === 'mouse' && e.button !== 0)) return;
  sw = { w, card: w.querySelector('.ev'), x: e.clientX, y: e.clientY, dx: 0, on: false, id: e.pointerId };
});
document.addEventListener('pointermove', e => {
  if (!sw || e.pointerId !== sw.id) return;
  const dx = e.clientX - sw.x, dy = e.clientY - sw.y;
  if (!sw.on) {
    if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { sw = null; return; } // scrolling
    if (Math.abs(dx) < 12) return;
    sw.on = true;
    sw.w.classList.add('dragging');
    try { sw.w.setPointerCapture(e.pointerId); } catch { }
  }
  sw.dx = dx;
  sw.w.classList.toggle('right', dx > 0);
  sw.w.classList.toggle('left', dx < 0);
  sw.card.style.transform = `translateX(${dx}px)`;
});
// Swiping the day card: finger to the right shows the next day (Hebrew reads right to left).
let ds = null;
function moveDay(n) {
  const t0 = D.today();
  const next = n === 0 ? t0 : D.addDays(homeDay || t0, n);
  if (next < D.addDays(t0, -7) || next > D.addDays(t0, 90)) return;
  homeDay = next;
  render();
  const c = $('#today-card');
  if (c && n && !reduced()) c.animate([{ transform: `translateX(${n > 0 ? -40 : 40}px)`, opacity: 0.3 }, { transform: 'none', opacity: 1 }], { duration: 220, easing: 'ease-out' });
}
document.addEventListener('pointerdown', e => {
  const c = e.target.closest('#today-card');
  if (!c || (e.pointerType === 'mouse' && e.button !== 0)) return;
  ds = { c, x: e.clientX, y: e.clientY, dx: 0, on: false, id: e.pointerId };
});
document.addEventListener('pointermove', e => {
  if (!ds || e.pointerId !== ds.id) return;
  const dx = e.clientX - ds.x, dy = e.clientY - ds.y;
  if (!ds.on) {
    if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { ds = null; return; }
    if (Math.abs(dx) < 12) return;
    ds.on = true;
    try { ds.c.setPointerCapture(e.pointerId); } catch { }
  }
  ds.dx = dx;
  ds.c.style.transform = `translateX(${dx * 0.5}px)`;
});
function daySwipeEnd(e) {
  if (!ds || e.pointerId !== ds.id) return;
  const { c, dx, on } = ds;
  ds = null;
  if (!on) return;
  swipedAt = Date.now();
  c.style.transform = '';
  if (Math.abs(dx) > 60) moveDay(dx > 0 ? 1 : -1);
}
document.addEventListener('pointerup', daySwipeEnd);
document.addEventListener('pointercancel', daySwipeEnd);

function swipeEnd(e) {
  if (!sw || e.pointerId !== sw.id) return;
  const { w, card, dx, on } = sw;
  sw = null;
  if (!on) return;
  swipedAt = Date.now();
  w.classList.remove('dragging');
  if (Math.abs(dx) > Math.min(110, w.offsetWidth * 0.3)) {
    w.classList.add('open');
    card.style.transform = `translateX(${dx > 0 ? 84 : -84}px)`;
    if (navigator.vibrate) try { navigator.vibrate(15); } catch { }
    actions['del-ev']({ dataset: { id: w.dataset.id } });
  } else {
    card.style.transform = '';
    w.classList.remove('left', 'right');
  }
}
document.addEventListener('pointerup', swipeEnd);
document.addEventListener('pointercancel', swipeEnd);

document.addEventListener('click', e => {
  if (Date.now() - swipedAt < 400 && e.target.closest('.swipe, #today-card')) { e.preventDefault(); e.stopPropagation(); return; }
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
  if (el.id === 'f-files') { await addFiles([...el.files]); el.value = ''; }
  if (el.dataset.f === 'date' && view.name === 'eventForm') { collect(); draft._t.date = 1; rerenderDetails(); }
  const k = kid();
  if (el.id === 's-name' && el.value.trim()) { k.name = el.value.trim(); save(); }
  if (el.id === 's-rem') { k.reminder = el.value; save(); toast('נשמר'); }
  if (el.id === 's-eve') { k.evening = el.checked; save(); }
});

function analyzeAndShow() { collect(); analyzeDraft(); rerenderDetails(); }
let sugTimer;
document.addEventListener('input', e => {
  if (e.target.type === 'date') e.target.classList.toggle('empty', !e.target.value);
  if (e.target.id !== 'f-msg') return;
  draft.message = e.target.value;
  clearTimeout(sugTimer);
  sugTimer = setTimeout(analyzeAndShow, 400);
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
    if (txt) { const ta = $('#f-msg'); ta.value = (ta.value ? ta.value + '\n' : '') + txt; draft.message = ta.value; analyzeAndShow(); }
  }
});

// ---------- install prompt ----------
let installEvt = null;
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault(); installEvt = e;
  if (view.name === 'settings') render();
  document.querySelectorAll('.g-install').forEach(el => { el.innerHTML = installSteps(); });
});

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
  // Plans made before daily study units: rebuild once, on the kid's own phone.
  if ((S.planV || 1) < 2 && S.me.role === 'kid' && S.kids[S.me.kidId]) { replan(S.kids[S.me.kidId]); }
  S.planV = 2;
  save();
  view = { name: startView(), p: {} };
} else view = S.introSeen ? { name: 'welcome', p: {} } : { name: 'guide', p: { intro: 1 } };
try { history.replaceState(view, ''); } catch { }
render();
splash();

// ---------- family sync ----------
function onSync(kind) {
  const typing = document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
  const safe = !$('#sheet').classList.contains('open') && !typing && !['eventForm', 'onbKid', 'onbParent'].includes(view.name);
  if (kind === 'status' && view.name !== 'settings') return;
  if (view.name === 'eventPage' && !S.events[view.p.id]) { if (safe) go('home', {}, true); return; }
  if (safe) render(); else renderLater = true;
}
sync.init({ state: S, save, changed: onSync });
onSave(() => sync.noteSave());
if (S.me?.role === 'kid' && S.kids[S.me.kidId]) sync.markMine(S.me.kidId);
sync.start();
setTimeout(shareFiles, 4000);
window.addEventListener('online', () => setTimeout(shareFiles, 3000));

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
