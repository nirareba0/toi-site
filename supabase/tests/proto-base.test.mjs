// supabase/proto-base.sql: 試作を土台にした次の版（大人の入口・お礼・載せない理由と書き直し）
// 本物の Supabase の代わりに PGlite で、本番と同じ順に SQL を流し、Vault・pg_net・LINE への送信だけ差し替える。
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const dir = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => fs.readFileSync(path.join(dir, '..', f), 'utf8').replace(/^create extension .*$/gm, '');
let db;

const admin = async (sql, params = []) => (await db.query(sql, params)).rows;
async function as(role, sql, params = []) {
  await db.exec(`set role ${role}`);
  try { return (await db.query(sql, params)).rows; } finally { await db.exec('reset role'); }
}
const anon = (sql, params) => as('anon', sql, params);
const rpc = async (sql, params) => (await anon(`select ${sql} as r`, params))[0].r;
const one = async (sql, params = []) => Object.values((await admin(`select ${sql}`, params))[0] ?? {})[0];
const rejects = (p, code) => assert.rejects(p, (e) => e.message.includes(code));

const H = (n) => String(n).repeat(32).slice(0, 32);
const TEEN = H('a'), ADULT = H('b'), OTHER = H('c'), TEEN_APP = H('d');
const TOKEN = 'f'.repeat(64);
const EP = (n) => `https://fcm.googleapis.com/fcm/send/next${n}`;

const SUPPORT = `
  create role anon; create role authenticated; create role service_role;
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant all on functions to anon, authenticated;
  create schema storage; create table storage.buckets (id text primary key, name text, public boolean);
  create schema vault;
  create table vault.secrets (name text primary key, secret text not null);
  create view vault.decrypted_secrets as select name, secret as decrypted_secret from vault.secrets;
  create function vault.create_secret(p_secret text, p_name text, p_description text default '') returns uuid language sql as $$
    insert into vault.secrets (name, secret) values (p_name, p_secret); select gen_random_uuid();
  $$;
  create schema net;
  create table public.net_calls (id serial, url text, headers jsonb);
  create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds int default 5000)
    returns bigint language sql as $$ insert into public.net_calls (url, headers) values (url, headers) returning id::bigint $$;
`;
const LINE_STUB = `
  create or replace function toi_line_api(p_path text, p_body jsonb) returns jsonb language sql as $$ select '{"status":"sent"}'::jsonb $$;
  create or replace function toi_line_send(p_to text, p_text text) returns jsonb language sql as $$ select '{"status":"sent"}'::jsonb $$;
`;
export const ORDER = ['schema.sql', 'line-notify.sql', 'line-sync.sql', 'line-reactions.sql'];

const ask = (h, body, feel = 'iraira', consent = false) => rpc('next_ask($1, $2, $3, $4)', [h, body, feel, consent]);
const replyTo = (h, q, body) => rpc('next_reply($1, $2, $3)', [h, q, body]);
const thank = (h, a, s = 'sakura') => rpc('next_thank($1, $2, $3)', [h, a, s]);
const mine = (h) => rpc('next_mine($1)', [h]);
const list = (h) => rpc('next_questions($1)', [h]);
const decide = (kind, id, action) => rpc('staff_decide($1, $2, $3, $4)', [TOKEN, kind, id, action]);
const reason = (kind, id, r) => rpc('staff_reason($1, $2, $3, $4)', [TOKEN, kind, id, r]);
const subscribe = (ep, hash) => anon('select save_push($1, $2, $3, $4, true)', [ep, 'BPk-abc_1', 'au_th-1', hash]);
const outbox = async () => (await admin('select endpoint, kind from push_outbox order by id')).map((r) => [r.endpoint, r.kind]);
const clearOutbox = () => db.exec('delete from push_outbox; delete from net_calls;');
const resetRate = () => db.exec('delete from next_rate');
const LONG = 'わたしは、いらいらする日は少し歩くようにしています。あなたはどうしてる？';

before(async () => {
  db = new PGlite();
  await db.exec(SUPPORT);
  for (const f of ORDER) await db.exec(read(f));
  await db.exec(LINE_STUB);
  for (const f of ['web-push.sql', 'app-standalone.sql', 'staff-review.sql', 'proto-base.sql', 'proto-base.sql']) await db.exec(read(f));
  for (const f of ['staff-review.sql', 'app-standalone.sql', 'web-push.sql']) await db.exec(read(f));   // あとから流し直しても残る
  await db.exec(`update push_settings set value = '24' where key = 'quiet_from_jst'; update push_settings set value = '0' where key = 'quiet_until_jst'`);
  // 運営の端末を1つ登録しておく
  const r = await rpc('staff_pair_start($1, $2)', [TOKEN, null]);
  await one('toi_staff_pair($1, $2)', [r.code, 'test']);
});

test('流す順: staff-review.sql が無ければ止まる', async () => {
  const bare = new PGlite();
  await bare.exec(SUPPORT);
  for (const f of ORDER) await bare.exec(read(f));
  await bare.exec(LINE_STUB);
  for (const f of ['web-push.sql', 'app-standalone.sql']) await bare.exec(read(f));
  await assert.rejects(bare.exec(read('proto-base.sql')), /staff-review\.sql を先に/);
  await bare.close();
});

test('ブラウザ（anon）から: お礼の表と、足した列は直接読めない。返事の表に直接書けない', async () => {
  await rejects(anon('select * from answer_thanks'), 'permission denied');
  await rejects(anon('select feel from questions'), 'permission denied');
  await rejects(anon('select reject_reason from answers'), 'permission denied');
  await rejects(anon("insert into answers (question_id, body, role_id) values (gen_random_uuid(), 'x', 'adult')"), '');
  await rejects(anon("select toi_next_rate_ok('x', 'ask')"), 'permission denied');
});

test('中高生が問いを届ける: 相談先の言葉は残さずに断る・連絡先も断る・短すぎ長すぎも断る', async () => {
  await resetRate();
  const before = await one('count(*)::int from questions');
  assert.deepEqual(await ask(TEEN, 'なんで死にたいって思うんだろう'), { ok: false, reason: 'sos' });
  assert.deepEqual(await ask(TEEN, 'なんでLINEのIDを聞かれるの？ 090-1234-5678'), { ok: false, reason: 'contact' });
  assert.deepEqual(await ask(TEEN, 'なん'), { ok: false, reason: 'length' });
  assert.equal(await one('count(*)::int from questions'), before, '断ったものは1行も残らない');
  await rejects(ask('anon-hash', 'なんで空は青いの？'), 'bad_hash');
  await rejects(ask(TEEN, 'なんで空は青いの？', 'ureshii'), 'bad_feel');
  const r = await ask(TEEN, 'なんで先生は宿題を多くするの？', 'iraira', true);
  assert.equal(r.ok, true);
  const row = (await admin('select approved, feel, consent, client_hash, source from questions where id = $1', [r.id]))[0];
  assert.deepEqual(row, { approved: false, feel: 'iraira', consent: true, client_hash: TEEN, source: 'web' });
  // 1日に5つまで
  for (let i = 0; i < 4; i++) assert.equal((await ask(TEEN, `なんで${i}番目の問いがあるの？`)).ok, true);
  assert.deepEqual(await ask(TEEN, 'なんで6つめは出せないの？'), { ok: false, reason: 'rate' });
});

test('1周: 大人が書く → 運営が理由つきで載せない → 大人の画面に理由 → 書き直す → 載せる → 問いを書いた子がお礼 → 大人に届く', async () => {
  await resetRate(); await clearOutbox();
  const q = (await ask(TEEN, 'なんで休みの日もつかれてるの？', 'tsukare')).id;
  assert.equal((await mine(TEEN)).questions.find((x) => x.id === q).status, 'pending');
  await decide('question', q, 'approve');
  await subscribe(EP(1), ADULT); await subscribe(EP(2), TEEN);

  // 一覧: 大人から見ると、問いを書いた子がいる・自分の問いではない・まだ書いていない
  const item = (await list(ADULT)).find((x) => x.id === q);
  assert.deepEqual([item.has_asker, item.mine, item.replied, item.feel], [true, false, false, 'tsukare']);
  assert.equal((await list(TEEN)).find((x) => x.id === q).mine, true);

  // 自分の問いには返事を書けない・短すぎは断る・連絡先は断る
  assert.deepEqual(await replyTo(TEEN, q, LONG), { ok: false, reason: 'own_question' });
  assert.deepEqual(await replyTo(ADULT, q, '短い'), { ok: false, reason: 'length' });
  assert.deepEqual(await replyTo(ADULT, q, LONG + ' mail: a@example.com'), { ok: false, reason: 'contact' });

  const w = await replyTo(ADULT, q, LONG);
  assert.equal(w.ok, true); assert.equal(w.revised, false);
  assert.deepEqual(await replyTo(ADULT, q, LONG), { ok: false, reason: 'already' }, '同じ問いに2回は書けない');
  const row = (await admin('select approved, role_id from answers where id = $1', [w.id]))[0];
  assert.deepEqual(row, { approved: false, role_id: 'adult' });
  assert.equal((await list(ADULT)).find((x) => x.id === q).replied, true);
  // 運営の列に「地域の大人」で並ぶ
  const qi = (await rpc('staff_queue($1)', [TOKEN])).items.find((x) => x.id === w.id);
  assert.equal(qi.role_label, '地域の大人');

  // 載せない → 理由を選ぶ
  await decide('answer', w.id, 'reject');
  await rejects(reason('answer', w.id, 'personal'), 'bad_reason');   // 問いの理由は返事に使えない
  assert.deepEqual(await reason('answer', w.id, 'push'), { ok: true });
  let r = (await mine(ADULT)).replies.find((x) => x.id === w.id);
  assert.deepEqual([r.status, r.reason], ['held', 'push']);
  assert.deepEqual(await outbox(), [], '載せないでは知らせない');

  // 書き直す（同じ関数）→ 運営の列に戻り、理由は消える
  const rw = await replyTo(ADULT, q, 'わたしは、休みの日につかれるのは、平日の気持ちが残っているからかもと思います。あなたはどう？');
  assert.deepEqual([rw.ok, rw.revised, rw.id], [true, true, w.id]);
  r = (await mine(ADULT)).replies.find((x) => x.id === w.id);
  assert.deepEqual([r.status, r.reason], ['pending', null]);
  assert.ok((await rpc('staff_queue($1)', [TOKEN])).items.some((x) => x.id === w.id));

  // 載せる → 大人に「載った」、問いを書いた子に「返事」
  await decide('answer', w.id, 'approve');
  const ob = await outbox();
  assert.ok(ob.some(([e, k]) => e === EP(1) && k === 'published'), JSON.stringify(ob));
  assert.ok(ob.some(([e, k]) => e === EP(2) && k === 'reply'), JSON.stringify(ob));
  const mq = (await mine(TEEN)).questions.find((x) => x.id === q);
  assert.equal(mq.status, 'live'); assert.equal(mq.answers.length, 1); assert.equal(mq.answers[0].role, '地域の大人');
  assert.equal(mq.answers[0].thanked, null);

  // お礼: 問いを書いた子だけ。ほかの端末・大人自身は送れない
  await clearOutbox();
  assert.deepEqual(await thank(OTHER, w.id), { ok: false, reason: 'not_asker' });
  assert.deepEqual(await thank(ADULT, w.id), { ok: false, reason: 'not_asker' });
  assert.deepEqual(await thank(TEEN, w.id, 'hoshi'), { ok: true, new: true });
  assert.deepEqual(await thank(TEEN, w.id, 'momo'), { ok: true, new: false }, '2回目は増えない');
  assert.deepEqual(await outbox(), [[EP(1), 'reaction']]);
  const m = await mine(ADULT);
  assert.deepEqual(m.thanks.map((t) => t.sticker), ['hoshi']);
  assert.equal(JSON.stringify(m.thanks).includes(w.id), false, 'お礼はどの返事へのものか出さない');
  assert.equal((await mine(TEEN)).questions.find((x) => x.id === q).answers[0].thanked, 'hoshi');
});

test('番号で結んだアプリからも、問いを書いた子としてお礼を送れる', async () => {
  await resetRate();
  const q = (await ask(TEEN, 'なんで朝はねむいの？', 'tsukare')).id;
  await decide('question', q, 'approve');
  const a = (await replyTo(OTHER, q, LONG)).id;
  await decide('answer', a, 'approve');
  assert.deepEqual(await thank(TEEN_APP, a), { ok: false, reason: 'not_asker' });
  await admin('insert into push_hash_links (from_hash, to_hash) values ($1, $2)', [TEEN, TEEN_APP]);
  assert.deepEqual(await thank(TEEN_APP, a), { ok: true, new: true });
  assert.ok((await mine(TEEN_APP)).questions.some((x) => x.id === q), 'アプリの側でも自分の問いが見える');
});

test('借りた問い（問いを書いた子がいない）は has_asker が false。お礼は送れない', async () => {
  const q = (await admin("insert into questions (body, approved, source, credit) values ('なぜ人は旅をするのか', true, 'podcast', '番組') returning id"))[0].id;
  assert.equal((await list(ADULT)).find((x) => x.id === q).has_asker, false);
});

test('問いの載せない理由: 書いた子の画面に出る。載せたら消える', async () => {
  await resetRate();
  const q = (await ask(TEEN, 'なんで○○中のあの人は意地悪なの？', 'iraira')).id;
  await decide('question', q, 'reject');
  await reason('question', q, 'personal');
  let x = (await mine(TEEN)).questions.find((y) => y.id === q);
  assert.deepEqual([x.status, x.reason], ['held', 'personal']);
  await decide('question', q, 'restore');
  x = (await mine(TEEN)).questions.find((y) => y.id === q);
  assert.deepEqual([x.status, x.reason], ['pending', null]);
});

test('一覧に載っている返事も入る（自分の返事は運営が載せてから）', async () => {
  await resetRate();
  const q = (await ask(TEEN, 'なんで雨の日は気分が重いの？', 'moyamoya')).id;
  await decide('question', q, 'approve');
  const a = (await replyTo(ADULT, q, LONG)).id;
  assert.deepEqual((await list(OTHER)).find((x) => x.id === q).answers, []);
  await decide('answer', a, 'approve');
  const ans = (await list(OTHER)).find((x) => x.id === q).answers;
  assert.deepEqual(ans.map((x) => [x.id, x.role]), [[a, '地域の大人']]);
});

test('大人の「心配な書きこみかも」: 運営だけが読める。見たら一覧から外れる', async () => {
  const q = (await admin("insert into questions (body, approved, client_hash) values ('なんで家に帰りたくないんだろう', true, $1) returning id", [TEEN]))[0].id;
  assert.deepEqual(await rpc('next_report($1, $2, $3)', [ADULT, q, '家で何かあるのかもしれない']), { ok: true });
  await rejects(anon('select * from question_reports'), 'permission denied');
  await rejects(rpc('staff_reports($1)', ['2'.repeat(64)]), '');
  const rs = await rpc('staff_reports($1)', [TOKEN]);
  const r = rs.find((x) => x.question_id === q);
  assert.equal(r.body, '家で何かあるのかもしれない');
  assert.deepEqual(await rpc('staff_report_done($1, $2)', [TOKEN, r.id]), { ok: true });
  assert.equal((await rpc('staff_reports($1)', [TOKEN])).some((x) => x.id === r.id), false);
});

test('大人の返事も、相談先の言葉を含む文は残さずに断る', async () => {
  await resetRate();
  const q = (await ask(TEEN, 'なんで夜はさびしくなるの？', 'kanashii')).id;
  await decide('question', q, 'approve');
  const before = await one('count(*)::int from answers');
  assert.deepEqual(await replyTo(ADULT, q, 'わたしも死にたいと思った夜がありました。あなたはどう？'), { ok: false, reason: 'sos' });
  assert.equal(await one('count(*)::int from answers'), before);
});

test('書いた人の端末が分からない返事（運営が入れた返事）には、お礼を送れない。画面にも送れないと分かる', async () => {
  await resetRate();
  const q = (await ask(TEEN, 'なんで部活の先輩はこわいの？', 'fuan')).id;
  await decide('question', q, 'approve');
  const a = (await admin("insert into answers (question_id, body, role_id, approved) values ($1, 'スタッフの返事です。あなたはどう思う？', 'staff', true) returning id", [q]))[0].id;
  assert.deepEqual(await thank(TEEN, a), { ok: false, reason: 'no_author' });
  assert.equal(await one('count(*)::int from answer_thanks where answer_id = $1', [a]), 0);
  const x = (await mine(TEEN)).questions.find((y) => y.id === q).answers.find((y) => y.id === a);
  assert.equal(x.thankable, false);
});

test('運営: 「載せない」のあと理由を選ばずに閉じても、あとで選べる', async () => {
  await resetRate();
  const q = (await ask(TEEN, 'なんで雨の日は眠いの？', 'tsukare')).id;
  await decide('question', q, 'approve');
  const a = (await replyTo(OTHER, q, LONG)).id;
  await decide('answer', a, 'reject');
  let u = await rpc('staff_unreasoned($1)', [TOKEN]);
  assert.ok(u.some((x) => x.id === a && x.kind === 'answer'));
  await reason('answer', a, 'identify');
  u = await rpc('staff_unreasoned($1)', [TOKEN]);
  assert.equal(u.some((x) => x.id === a), false);
});
