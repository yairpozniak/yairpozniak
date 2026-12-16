// Texts, subjects, themes.
export const APP_NAME = 'תכנוני';

export const TYPES = {
  test: { label: 'מבחן', icon: 'test' },
  project: { label: 'עבודה להגשה', icon: 'project' },
  reading: { label: 'קריאת ספר', icon: 'reading' },
  presentation: { label: 'פרזנטציה', icon: 'presentation' },
};

// Elementary (ג׳–ו׳) and middle school (ז׳–ט׳) subject lists.
export const SUBJECTS = [
  ['מתמטיקה', '#2f6ff0'], ['שפה', '#e5397a'], ['אנגלית', '#e89a00'], ['מדעים', '#0fa08c'],
  ['תנ״ך', '#7b55e8'], ['היסטוריה', '#b0601c'], ['גאוגרפיה', '#2f9e44'], ['מולדת וחברה', '#e0522d'],
  ['ערבית', '#0c88b0'], ['אחר', '#6f7a8e'],
];
export const SUBJECTS_MIDDLE = [
  ['מתמטיקה', '#2f6ff0'], ['לשון', '#e5397a'], ['ספרות', '#c2185b'], ['אנגלית', '#e89a00'], ['מדעים', '#0fa08c'],
  ['תנ״ך', '#7b55e8'], ['היסטוריה', '#b0601c'], ['גאוגרפיה', '#2f9e44'], ['אזרחות', '#e0522d'],
  ['ערבית', '#0c88b0'], ['צרפתית', '#3949ab'], ['אחר', '#6f7a8e'],
];
const EXTRA = ['#c2410c', '#0e7490', '#a21caf', '#4d7c0f', '#be123c', '#1d4ed8'];
export const extraColor = i => EXTRA[i % EXTRA.length];

export const THEMES = {
  teal: { name: 'תכנוני', c: '#2f6f86', soft: '#e2f0f3' },
  sky: { name: 'שמיים', c: '#2f6ff0', soft: '#e7efff' },
  berry: { name: 'פטל', c: '#e5397a', soft: '#ffe5ef' },
  sun: { name: 'שמש', c: '#ee7d0e', soft: '#fff0dc' },
  mint: { name: 'מנטה', c: '#0d9f8b', soft: '#dff6f2' },
  grape: { name: 'ענב', c: '#7552e6', soft: '#eee9ff' },
};

export const GRADES = [[3, 'ג׳'], [4, 'ד׳'], [5, 'ה׳'], [6, 'ו׳'], [7, 'ז׳'], [8, 'ח׳'], [9, 'ט׳']];

// Each entry is [to a boy, to a girl] or one neutral string.
export const CHEERS = [
  'צעד קטן כל יום, קפיצה גדולה בסוף.',
  'רבע שעה ביום עושה פלאים.',
  ['אתה מסוגל ליותר ממה שנדמה לך.', 'את מסוגלת ליותר ממה שנדמה לך.'],
  'מי שמתכנן, נרגע.',
  'כל V קטן מקרב אותך למטרה.',
  'טעויות הן חלק מהלמידה. ממשיכים!',
  ['המוח שלך גדל בכל פעם שאתה מתאמץ.', 'המוח שלך גדל בכל פעם שאת מתאמצת.'],
  'לאט ובטוח מגיעים רחוק.',
  'היום זה יום טוב להתקדם קצת.',
  'מתחילים בקטן, מסיימים בגדול.',
  'אלופים לא נולדים, הם מתאמנים.',
  'רק להתחיל. השאר בא לבד.',
  ['אתה בדרך הנכונה!', 'את בדרך הנכונה!'],
];
export const DONE_CHEERS = ['יש! עוד אחד מאחוריך.', 'כל הכבוד!', 'איזה יופי!', 'מעולה, ממשיכים!', 'וואו, איזו התמדה!', ['אלוף!', 'אלופה!']];
export const pick = (a, gender) => { const x = a[Math.floor(Math.random() * a.length)]; return Array.isArray(x) ? x[gender === 'f' ? 1 : 0] : x; };
