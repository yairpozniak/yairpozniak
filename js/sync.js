// Family sync through Firebase. Each kid is one document:
//   families/{code}            exists once the family is created
//   families/{code}/kids/{id}  { data: JSON of the kid's profile, events and tasks, v: change time, dev }
//   push/{id}                  what the reminder job needs: tokens, reminder time, the next two weeks
// The phone keeps working from its own copy; this only sends and receives changes.
// Only a kid's own phone writes that kid's document; parents only read.

const CONFIG = {
  apiKey: 'AIzaSyDsFTonjpIWI80ixgZJDkzBW9griWBJ2gw',
  authDomain: 'tichnuni.firebaseapp.com',
  projectId: 'tichnuni',
  storageBucket: 'tichnuni.firebasestorage.app',
  messagingSenderId: '618895521063',
  appId: '1:618895521063:web:4786e6164b9e074f9d6502',
};
const VAPID = 'BB9RZ10ivA_rLcx0ybSASvJPcfSWE3At0XH6YA0TMz7zJbJEA3SzxDg2mY7mzetYB7-KJ8N6ds3Gniui0zLnX5M';

let fb = null, app = null, db = null, user = null;
let S = null, saveLocal = () => { }, changed = () => { };
let unsub = null, listeningTo = null, timer = null, quiet = false;
export const status = { state: 'off' };   // off | connecting | ok | offline | error

const sv = () => (S.sync ||= { dev: Math.random().toString(36).slice(2, 10), mine: [], hash: {}, v: {}, mod: {} });
function hash(s) { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return String(h >>> 0) + ':' + s.length; }
function blobStr(id) {
  const events = {}, tasks = {};
  for (const e of Object.values(S.events)) if (e.kidId === id) events[e.id] = e;
  for (const t of Object.values(S.tasks)) if (t.kidId === id) tasks[t.id] = t;
  return JSON.stringify({ kid: S.kids[id], events, tasks });
}
function setStatus(st) { if (status.state !== st) { status.state = st; changed('status'); } }
function persist() { quiet = true; try { saveLocal(); } finally { quiet = false; } }

async function ready() {
  fb ||= await import('../vendor/firebase/firebase.js');
  if (!app) {
    app = fb.initializeApp(CONFIG);
    db = fb.initializeFirestore(app, { localCache: fb.memoryLocalCache() });
  }
  if (!user) {
    const auth = fb.getAuth(app);
    user = auth.currentUser || await new Promise(res => { const off = fb.onAuthStateChanged(auth, u => { off(); res(u); }); });
    if (!user) user = (await fb.signInAnonymously(auth)).user;
  }
  return fb;
}
const withTimeout = (p, ms = 8000) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

// ---- setup, called once from the app ----
export function init(opts) {
  S = opts.state; saveLocal = opts.save; changed = opts.changed;
  sv();
  window.addEventListener('online', () => { start(); flush(); });
  window.addEventListener('offline', () => setStatus('offline'));
}

// Called after every local save: note which of my kids changed, send soon.
export function noteSave() {
  if (quiet || !S?.familyCode) return;
  const s = sv();
  let dirty = false;
  for (const id of s.mine) {
    if (!S.kids[id]) continue;
    if (hash(blobStr(id)) !== s.hash[id]) { s.mod[id] = Math.max(Date.now(), (s.v[id] || 0) + 1); dirty = true; }
  }
  if (dirty) { clearTimeout(timer); timer = setTimeout(flush, 1200); }
}
export function markMine(id) {
  const s = sv();
  if (!s.mine.includes(id)) s.mine.push(id);
  persist(); noteSave();
}

// ---- receive ----
export async function start() {
  if (!S?.familyCode || listeningTo === S.familyCode) return;
  if (!navigator.onLine) { setStatus('offline'); return; }
  setStatus('connecting');
  try {
    const f = await withTimeout(ready());
    const code = S.familyCode;
    if (sv().mine.length) {
      const fam = await withTimeout(f.getDoc(f.doc(db, 'families', code)));
      if (!fam.exists()) await withTimeout(f.setDoc(f.doc(db, 'families', code), { created: Date.now() }));
    }
    unsub?.();
    listeningTo = code;
    unsub = f.onSnapshot(f.collection(db, 'families', code, 'kids'), snap => {
      let got = false;
      for (const ch of snap.docChanges()) if (ch.type !== 'removed' && !ch.doc.metadata.hasPendingWrites) got = apply(ch.doc.id, ch.doc.data()) || got;
      if (got) { persist(); changed('data'); }
      setStatus('ok');
      flush();
    }, () => { listeningTo = null; setStatus('error'); });
  } catch { listeningTo = null; setStatus(navigator.onLine ? 'error' : 'offline'); }
}
export function stop() { unsub?.(); unsub = null; listeningTo = null; }

function apply(id, d) {
  const s = sv();
  if (!d?.data || d.v <= (s.v[id] || 0)) return false;
  const dirty = S.kids[id] && hash(blobStr(id)) !== s.hash[id];
  if (dirty && s.mine.includes(id) && (s.mod[id] || 0) > d.v) return false;   // my newer change wins; it goes up next
  let blob;
  try { blob = JSON.parse(d.data); } catch { return false; }
  for (const e of Object.values(S.events)) if (e.kidId === id) delete S.events[e.id];
  for (const t of Object.values(S.tasks)) if (t.kidId === id) delete S.tasks[t.id];
  S.kids[id] = blob.kid;
  Object.assign(S.events, blob.events || {});
  Object.assign(S.tasks, blob.tasks || {});
  s.hash[id] = hash(blobStr(id));
  s.v[id] = d.v;
  return true;
}

// ---- send ----
async function flush() {
  clearTimeout(timer);
  if (!S?.familyCode || listeningTo !== S.familyCode) return;
  const s = sv();
  for (const id of s.mine) {
    if (!S.kids[id]) continue;
    const str = blobStr(id), h = hash(str);
    if (h === s.hash[id]) continue;
    const v = Math.max(s.mod[id] || Date.now(), (s.v[id] || 0) + 1);
    try {
      await fb.setDoc(fb.doc(db, 'families', S.familyCode, 'kids', id), { data: str, v, dev: s.dev });
      s.hash[id] = h; s.v[id] = v;
      persist();
      sendSchedule(id);
    } catch { setStatus(navigator.onLine ? 'error' : 'offline'); return; }
  }
}

// What the reminder job needs for the next two weeks.
function sendSchedule(id) {
  const k = S.kids[id];
  if (!k || !db) return;
  const days = {};
  const today = new Date(); today.setHours(12);
  const ds = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const keep = new Set(Array.from({ length: 14 }, (_, i) => { const d = new Date(today); d.setDate(d.getDate() + i); return ds(d); }));
  for (const t of Object.values(S.tasks)) {
    if (t.kidId !== id || !keep.has(t.date)) continue;
    const day = (days[t.date] ||= { n: 0, d: 0, f: '' });
    day.n++; if (t.done) day.d++;
    if (!day.f) day.f = String(t.text || '').slice(0, 80);
  }
  fb.setDoc(fb.doc(db, 'push', id), { name: k.name, g: k.gender || 'm', rem: k.reminder || '16:00', eve: k.evening !== false, days, at: Date.now() }, { merge: true }).catch(() => { });
}

// ---- family code ----
export async function familyExists(code) {
  try { const f = await withTimeout(ready()); return (await withTimeout(f.getDoc(f.doc(db, 'families', code)))).exists(); }
  catch { return null; }   // unknown: no internet
}
export async function joinFamily(code) {
  stop();
  const s = sv();
  S.familyCode = code;
  for (const id of s.mine) { s.hash[id] = ''; s.v[id] = 0; s.mod[id] = Date.now(); }
  persist();
  await start();
}

// ---- reminders on this phone ----
export function pushSupport() {
  if (!('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) return 'unsupported';
  return Notification.permission;   // default | granted | denied
}
export async function enablePush(id) {
  if (pushSupport() === 'unsupported') return 'unsupported';
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return 'denied';
  try {
    const f = await withTimeout(ready());
    if (!(await f.isSupported())) return 'unsupported';
    const reg = await navigator.serviceWorker.ready;
    const token = await withTimeout(f.getToken(f.getMessaging(app), { vapidKey: VAPID, serviceWorkerRegistration: reg }), 15000);
    if (!token) return 'error';
    await withTimeout(f.setDoc(f.doc(db, 'push', id), { tokens: { [token]: Date.now() } }, { merge: true }));
    sv().push = { ...(sv().push || {}), [id]: true };
    persist();
    sendSchedule(id);
    return 'ok';
  } catch { return 'error'; }
}
export const pushOn = id => !!sv().push?.[id] && pushSupport() === 'granted';

// ---- files (photos, PDFs) ----
// A file is split into text pieces of up to ~500KB, one document each:
//   families/{code}/files/{fileId}_{i}   { d: base64 piece, n: number of pieces, mime }
// so parents (and a new phone) can open what the kid attached.
const PIECE = 700000;
const b64 = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
const fileDoc = (id, i) => fb.doc(db, 'families', S.familyCode, 'files', `${id}_${i}`);

export async function uploadFile(id, blob, mime) {
  if (!S?.familyCode || !navigator.onLine) return 0;
  try {
    await withTimeout(ready());
    const s = await b64(blob);
    const n = Math.max(1, Math.ceil(s.length / PIECE));
    for (let i = 0; i < n; i++) await withTimeout(fb.setDoc(fileDoc(id, i), { d: s.slice(i * PIECE, (i + 1) * PIECE), n, mime }), 30000);
    return n;
  } catch { return 0; }
}

export async function downloadFile(id) {
  if (!S?.familyCode) return null;
  try {
    await withTimeout(ready());
    const first = await withTimeout(fb.getDoc(fileDoc(id, 0)), 20000);
    if (!first.exists()) return null;
    const { n, mime } = first.data();
    const parts = [first.data().d];
    for (let i = 1; i < n; i++) parts.push((await withTimeout(fb.getDoc(fileDoc(id, i)), 20000)).data().d);
    const bin = atob(parts.join(''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  } catch { return null; }
}

export async function removeFile(id, n) {
  if (!S?.familyCode || !n) return;
  try { await ready(); for (let i = 0; i < n; i++) await fb.deleteDoc(fileDoc(id, i)); } catch { /* the job can live with leftovers */ }
}
