// Local data store. Stage 1 keeps everything on this device;
// stage 2 swaps the save/load functions for the family server, same shape.
const KEY = 'studyapp.v1';
let mem = null;

const empty = () => ({
  v: 1,
  me: null,            // { role: 'kid'|'parent', kidId?, name }
  familyCode: null,
  parents: [],         // [{ id, name }]
  kids: {},            // id -> { id, name, grade, theme, reminder, evening, blocked: [], subjects: [] }
  events: {},          // id -> event
  tasks: {},           // id -> task
  dismissedMissed: null,
});

export function load() {
  if (mem) return mem;
  try { mem = JSON.parse(localStorage.getItem(KEY)) || empty(); } catch { mem = empty(); }
  return mem;
}
let listener = null;
export const onSave = fn => { listener = fn; };
export function save() {
  try { localStorage.setItem(KEY, JSON.stringify(mem)); } catch { /* storage full or blocked */ }
  listener?.();
}
export function reset() { mem = empty(); save(); }

export const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);
export const newFamilyCode = () => String(Math.floor(100000 + Math.random() * 900000));

// ---- Files (images, PDFs) live in IndexedDB, not in the JSON state ----
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    try {
      const r = indexedDB.open('studyapp-files', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('files');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    } catch (e) { rej(e); }
  });
  return dbp;
}
const memFiles = new Map();
export async function putFile(id, blob) {
  try {
    const d = await db();
    await new Promise((res, rej) => { const tx = d.transaction('files', 'readwrite'); tx.objectStore('files').put(blob, id); tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
  } catch { memFiles.set(id, blob); }
}
export async function getFile(id) {
  if (memFiles.has(id)) return memFiles.get(id);
  try {
    const d = await db();
    return await new Promise((res, rej) => { const r = d.transaction('files').objectStore('files').get(id); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  } catch { return null; }
}
export async function delFile(id) {
  memFiles.delete(id);
  try { const d = await db(); d.transaction('files', 'readwrite').objectStore('files').delete(id); } catch { /* ignore */ }
}

// Shrink photos before storing: long side 1600px, JPEG.
export function shrinkImage(file, max = 1600) {
  return new Promise(resolve => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      c.toBlob(b => resolve(b || file), 'image/jpeg', 0.82);
    };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(file); };
    img.src = url;
  });
}
