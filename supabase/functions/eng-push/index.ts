// eng-push: scheduled + test web push for the English board (eng_* tables only)
import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

const URL_ = Deno.env.get('SUPABASE_URL')!;
const SRK = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const PUB = Deno.env.get('ENG_VAPID_PUBLIC')!;
const PRIV = Deno.env.get('ENG_VAPID_PRIVATE')!;
const CRON = Deno.env.get('ENG_CRON_SECRET')!;
const SUBJ = Deno.env.get('ENG_VAPID_SUBJECT') || 'mailto:sanaa@board.eg';
const TEACHER = 'sanaa@board.eg';
const APP = 'https://sugar-store-eg.github.io/eng-board/';
webpush.setVapidDetails(SUBJ, PUB, PRIV);
const db = createClient(URL_, SRK, { auth: { persistSession: false } });

const ROUND = 8, GRACE = 3 * 3600e3;
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type, x-cron-secret, apikey', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

type N = { key: string; title: string; body: string; tag: string };

function cairoParts(d = new Date()) {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit', hour12: false });
  const [h, m] = f.format(d).split(':').map(Number);
  return { h, m };
}
function clock(iso: string) {
  return new Intl.DateTimeFormat('ar-EG', { timeZone: 'Africa/Cairo', hour: 'numeric', minute: '2-digit', hour12: true, numberingSystem: 'latn' }).format(new Date(iso));
}

async function compute(): Promise<N[]> {
  const out: N[] = [];
  const now = Date.now();
  const { h } = cairoParts();
  const [g, st, sch, ses, skills] = await Promise.all([
    db.from('eng_groups').select('*'), db.from('eng_students').select('*'),
    db.from('eng_schedule').select('*'), db.from('eng_sessions').select('*').order('started_at', { ascending: false }),
    db.from('eng_skills').select('key,active'),
  ]);
  const groups = g.data || [], students = st.data || [], schedule = sch.data || [], sessions = ses.data || [];
  const skillKeys = (skills.data || []).filter((s: any) => s.active !== false).map((s: any) => s.key);
  const gname = (id: string) => groups.find((x: any) => x.id === id)?.name || '';

  // 1) session reminder: 0..120 min before a planned, not-started slot (any hour)
  for (const x of schedule) {
    if (x.status !== 'planned' || x.session_id) continue;
    const t = new Date(x.scheduled_at).getTime();
    const mins = (t - now) / 60000;
    if (mins > 0 && mins <= 120) {
      out.push({ key: 'slot:' + x.id, tag: 'slot', title: 'حصة كمان شوية', body: `${gname(x.group_id)} الساعة ${clock(x.scheduled_at)}` });
    }
  }

  // morning-only types: from 9:00 to 21:00 Cairo time
  if (h < 9 || h >= 21) return out;

  const attIds = groups.flatMap((gr: any) => sessions.filter((s: any) => s.group_id === gr.id).slice(0, 24)).map((s: any) => s.id);
  let att: any[] = [], rat: any[] = [];
  if (attIds.length) {
    const [a, r] = await Promise.all([db.from('eng_attendance').select('*').in('session_id', attIds), db.from('eng_ratings').select('*').in('session_id', attIds)]);
    att = a.data || []; rat = r.data || [];
  }
  for (const gr of groups) {
    const gSessions = sessions.filter((s: any) => s.group_id === gr.id);
    const ended = gSessions.filter((s: any) => s.ended_at);
    const passed = schedule.filter((x: any) => x.group_id === gr.id && x.status === 'planned' && !x.session_id && new Date(x.scheduled_at).getTime() < now - GRACE).length;
    const prior = Math.max(0, Math.min(7, Number(gr.prior_sessions) || 0));
    const done = ended.length + passed + prior;
    const pos = (done % ROUND) + 1, roundNo = Math.floor(done / ROUND) + 1;
    const roundIds = ended.slice(0, ROUND).map((s: any) => s.id);
    const gs = students.filter((s: any) => s.group_id === gr.id);
    const startOf: Record<string, number> = {};
    gSessions.forEach((s: any) => { startOf[s.id] = new Date(s.started_at).getTime(); });
    const readyNames: string[] = [];
    for (const s of gs) {
      const created = s.created_at ? new Date(s.created_at).getTime() : 0;
      const mine = roundIds.filter((id: string) => (startOf[id] || 0) >= created - 60000);
      const map: Record<string, string> = {};
      att.filter((r) => r.student_id === s.id).forEach((r) => { map[r.session_id] = r.status; });
      let present = 0, streak = 0, counting = true;
      for (const id of mine) { const a = (map[id] || 'present'); if (a === 'absent') { if (counting) streak++; } else { present++; counting = false; } }
      if (streak >= 2) out.push({ key: `abs:${gr.id}:${s.id}:${mine[0]}`, tag: 'abs', title: 'تنبيه غياب', body: `${s.name} غاب سيشنين ورا بعض — ${gr.name}` });
      const total = mine.length, rate = total ? present / total : 0;
      const vals = skillKeys.map((k: string) => {
        const v = rat.filter((r) => r.student_id === s.id && r.skill === k && r.value).map((r) => r.value);
        return v.length ? v.reduce((a: number, b: number) => a + b, 0) / v.length : 0;
      }).filter((v: number) => v > 0);
      const avg = vals.length ? Math.round((vals.reduce((a: number, b: number) => a + b, 0) / vals.length) * 10) / 10 : 0;
      if ((total === 0 || rate >= 0.75) && (avg === 0 || avg >= 3)) readyNames.push(s.name);
    }
    if (pos >= 7) {
      out.push({ key: `rnd:${gr.id}:${roundNo}`, tag: 'rnd', title: 'الراوند قرّب يخلص', body: `${gr.name}: سيشن ${pos} من ${ROUND}` });
      if (readyNames.length) out.push({ key: `ready:${gr.id}:${roundNo}`, tag: 'ready', title: 'جاهزين للتجديد', body: `${readyNames.join('، ')} — ${gr.name}` });
    }
    const last = ended[0];
    if (last) {
      const rated = new Set(rat.filter((r) => r.session_id === last.id).map((r) => r.student_id));
      const missing = gs.filter((s: any) => !rated.has(s.id));
      if (missing.length) out.push({ key: `rate:${last.id}`, tag: 'rate', title: 'تقييم ناقص', body: `${missing.length === 1 ? missing[0].name : missing.length + ' طلاب'} من غير تقييم بعد حصة ${gr.name}` });
    }
  }
  return out;
}

async function sendTo(subs: any[], n: { title: string; body: string; tag: string }) {
  const payload = JSON.stringify({ title: n.title, body: n.body, tag: n.tag, url: APP });
  let ok = 0, gone = 0, fail = 0;
  for (const s of subs) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 6 * 3600 });
      ok++;
    } catch (e: any) {
      if (e?.statusCode === 404 || e?.statusCode === 410) { gone++; await db.from('eng_push_subs').delete().eq('id', s.id); } else fail++;
    }
  }
  return { ok, gone, fail };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const { data: subsData } = await db.from('eng_push_subs').select('*');
  const subs = subsData || [];
  // test from the app: caller must be the teacher's signed-in session
  const authz = req.headers.get('authorization') || '';
  if (req.headers.get('x-cron-secret') !== CRON) {
    const jwt = authz.replace(/^Bearer\s+/i, '');
    const { data: u } = await db.auth.getUser(jwt);
    if (!jwt || u?.user?.email !== TEACHER) return json({ error: 'unauthorized' }, 401);
    let body: any = {}; try { body = await req.json(); } catch (_) {}
    const mine = body.endpoint ? subs.filter((s: any) => s.endpoint === body.endpoint) : subs;
    const r = await sendTo(mine, { title: 'بورد الحصص', body: 'الإشعارات شغالة ✅', tag: 'test' });
    return json({ test: true, subs: mine.length, ...r });
  }
  if (!subs.length) return json({ subs: 0, sent: 0 });
  const list = await compute();
  if (!list.length) return json({ subs: subs.length, due: 0, sent: 0 });
  const { data: sentRows } = await db.from('eng_push_sent').select('key').in('key', list.map((n) => n.key));
  const sent = new Set((sentRows || []).map((r: any) => r.key));
  let sentCount = 0;
  for (const n of list.filter((n) => !sent.has(n.key))) {
    const ins = await db.from('eng_push_sent').insert({ key: n.key });
    if (ins.error) continue; // already claimed by a parallel run
    const r = await sendTo(subs, n);
    if (r.ok) sentCount++;
  }
  return json({ subs: subs.length, due: list.length, sent: sentCount });
});
