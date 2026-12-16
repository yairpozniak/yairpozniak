// Date helpers. All dates are local 'YYYY-MM-DD' strings.
export const pad = n => String(n).padStart(2, '0');
export const toStr = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
export const today = () => toStr(new Date());
export const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return toStr(d); };
export const diffDays = (a, b) => Math.round((parse(b) - parse(a)) / 864e5); // b - a
export const weekday = s => parse(s).getDay(); // 0 = Sunday

export const DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
export const DAYS_SHORT = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'];
export const MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];

export const fmtLong = s => { const d = parse(s); return `יום ${DAYS[d.getDay()]}, ${d.getDate()} ב${MONTHS[d.getMonth()]}`; };
export const fmtShort = s => { const d = parse(s); return `${d.getDate()}.${d.getMonth() + 1}`; };

export function relDays(s, from = today()) {
  const n = diffDays(from, s);
  if (n === 0) return 'היום';
  if (n === 1) return 'מחר';
  if (n === 2) return 'מחרתיים';
  if (n === -1) return 'אתמול';
  if (n < 0) return `לפני ${-n} ימים`;
  if (n < 14) return `בעוד ${n} ימים`;
  const w = Math.round(n / 7);
  return w === 2 ? 'בעוד שבועיים' : `בעוד ${w} שבועות`;
}

export function greeting(name, d = new Date()) {
  const h = d.getHours();
  const part = h >= 5 && h < 12 ? 'בוקר טוב' : h >= 12 && h < 17 ? 'צהריים טובים' : h >= 17 && h < 22 ? 'ערב טוב' : 'לילה טוב';
  return `${part}, ${name}!`;
}
