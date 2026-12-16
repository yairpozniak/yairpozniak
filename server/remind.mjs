// Sends the daily and evening study reminders. Runs every 15 minutes on GitHub Actions.
// Reads push/{kidId} documents (written by the app) and sends a web push to each kid's phones.
import admin from 'firebase-admin';

const SA = process.env.FIREBASE_SA;
if (!SA) { console.log('No FIREBASE_SA secret yet; nothing to do.'); process.exit(0); }
admin.initializeApp({ credential: admin.credential.cert(JSON.parse(SA)) });
const db = admin.firestore();

// Israel time now.
const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  .formatToParts(new Date()).map(p => [p.type, p.value]));
const date = `${parts.year}-${parts.month}-${parts.day}`;
const now = Number(parts.hour) * 60 + Number(parts.minute);
const mins = s => { const [h, m] = String(s || '16:00').split(':').map(Number); return h * 60 + (m || 0); };
const EVENING = 19 * 60 + 30;
const WINDOW = 3 * 60;   // a late run still sends, up to 3 hours after the time

function messages(d) {
  const day = d.days?.[date];
  if (!day?.n || day.d >= day.n) return [];
  const sent = d.sent || {};
  const f = d.g === 'f';
  const out = [];
  const rem = mins(d.rem);
  if (sent.daily !== date && now >= rem && now < rem + WINDOW) {
    out.push({ kind: 'daily', title: `${d.name}, מה מחכה לך היום? 📚`, body: day.n === 1 ? `משימה אחת: ${day.f}` : `${day.n} משימות. הראשונה: ${day.f}` });
  } else if (d.eve !== false && sent.eve !== date && now >= EVENING && now < EVENING + WINDOW && rem < EVENING) {
    const left = day.n - day.d;
    out.push({ kind: 'eve', title: `${d.name}, כמעט סיימת להיום!`, body: left === 1 ? 'נשארה משימה אחת. רק עוד קצת! 💪' : `נשארו ${left} משימות. רק עוד קצת! 💪` });
  }
  return out;
}

const snap = await db.collection('push').get();
let sentCount = 0;
for (const docSnap of snap.docs) {
  const d = docSnap.data();
  const tokens = Object.keys(d.tokens || {});
  if (!tokens.length) continue;
  for (const m of messages(d)) {
    const res = await admin.messaging().sendEachForMulticast({
      tokens,
      data: { title: m.title, body: m.body, tag: `tichnuni-${m.kind}`, url: './' },
      webpush: { headers: { Urgency: 'high', TTL: '10800' } },
    });
    const dead = [];
    res.responses.forEach((r, i) => {
      const code = r.error?.code || '';
      if (code.includes('registration-token-not-registered') || code.includes('invalid-registration-token')) dead.push(tokens[i]);
    });
    const update = { sent: { ...(d.sent || {}), [m.kind]: date } };
    await docSnap.ref.set(update, { merge: true });
    for (const t of dead) await docSnap.ref.update(new admin.firestore.FieldPath('tokens', t), admin.firestore.FieldValue.delete());
    sentCount += res.successCount;
    console.log(`${docSnap.id}: ${m.kind}, ${res.successCount}/${tokens.length} sent, ${dead.length} removed`);
  }
}
console.log(`${date} ${parts.hour}:${parts.minute} Israel time: ${snap.size} kids checked, ${sentCount} notifications sent.`);
