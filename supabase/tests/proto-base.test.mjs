// supabase/proto-base.sql: 試作を土台にした次の版（大人の入口・お礼・載せない理由と書き直し）
// 本物の Supabase の代わりに PGlite で、本番と同じ順に SQL を流し、Vault・pg_net・LINE への送信だけ差し替える。
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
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
const AGY = '7'.repeat(64);
const sha = (t) => createHash('sha256').update(t).digest('hex');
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
  for (const f of ['web-push.sql', 'app-standalone.sql', 'staff-review.sql', 'agy-review.sql', 'proto-base.sql', 'proto-base.sql']) await db.exec(read(f));
  // あとから流し直しても残る（staff-review.sql を流し直したら proto-base.sql も流し直す。toi_review_pending を上書きしているため）
  for (const f of ['staff-review.sql', 'app-standalone.sql', 'web-push.sql', 'agy-review.sql', 'proto-base.sql']) await db.exec(read(f));
  await one('toi_agy_register($1, $2)', [sha(AGY), 'test']);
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
  await bare.exec(read('staff-review.sql'));
  await assert.rejects(bare.exec(read('proto-base.sql')), /agy-review\.sql を先に/);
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

// ---------------------------------------------------------------- 載せる前の確かめ（Agy）とのつなぎ（2026-11-30）

const setMode = (m) => db.exec(`update push_settings set value = '${m}' where key = 'agy_mode'`);
const agyTake = (limit = 50) => rpc('agy_take($1, $2)', [AGY, limit]);
const agyDecide = (kind, id, verdict, reason = 'none') => rpc('agy_decide($1, $2, $3, $4, $5)', [AGY, kind, id, verdict, reason]);
const pending = () => one('toi_review_pending()');
// 見回り役（scripts/agy-worker.mjs）を、PGlite を相手に回す。判定役は差し替える（Agy は呼ばない）
const workerRpc = (fn, args) => {
  const keys = Object.keys(args);
  return rpc(`${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')})`, keys.map((k) => args[k]));
};
const { runOnce } = await import(pathToFileURL(path.join(dir, '..', '..', 'scripts', 'agy-worker.mjs')).href);
const patrol = (judge) => runOnce({ rpc: workerRpc, judge, token: AGY, limit: 50 });
// 判定役に渡るのは本文だけ（id は渡さない）。だから本文で見分ける
const judgeBy = (pick) => async (it) => pick(it) ?? { verdict: 'pass', reason: 'none' };
const settle = () => patrol(judgeBy(() => null));   // ほかのテストの残りを先に読み終えておく（数を比べる前）
async function live(fn) { await setMode('live'); try { await fn(); } finally { await setMode('shadow'); } }
// 毎回新しい大人の端末を使う（同じ端末から30分に3件以上は「連投」の決まりで保留になるため）
let AD, AD2;
const fresh = () => randomBytes(16).toString('hex');
async function approvedQuestion(body) {
  AD = fresh(); AD2 = fresh();
  const q = (await ask(TEEN, body, 'moyamoya')).id;
  await decide('question', q, 'approve');
  return q;
}

test('Agy（live）: 運営が見なくても、Agy が通した大人の返事は載り、大人に「載った」・問いを書いた子に「返事」が届く', async () => live(async () => {
  await resetRate(); await clearOutbox();
  const q = await approvedQuestion('なんで夜になると不安になるの？');
  await subscribe(EP(11), AD); await subscribe(EP(12), TEEN);
  const before = await pending();
  const a = (await replyTo(AD, q, LONG)).id;
  assert.equal(await pending(), before, 'Agy がまだ読んでいない返事では、運営の「承認待ち」は増えない');
  const s = await patrol(judgeBy(() => null));
  assert.ok(s.published >= 1, JSON.stringify(s));
  assert.equal(await one('approved from answers where id = $1', [a]), true);
  const ob = await outbox();
  assert.ok(ob.some(([e, k]) => e === EP(11) && k === 'published'), JSON.stringify(ob));
  assert.ok(ob.some(([e, k]) => e === EP(12) && k === 'reply'), JSON.stringify(ob));
  assert.equal((await mine(AD)).replies.find((x) => x.id === a).status, 'live');
  assert.equal(await one("count(*)::int from review_log where target_id = $1 and actor = 'agy' and action = 'pass' and mode = 'live'", [a]), 1);
}));

test('Agy（live）: 下げた返事は大人に理由が出て書き直せる → 印が消えて読み直す → 通れば載る。運営の数には下げた間だけ入る', async () => live(async () => {
  await resetRate();
  const q = await approvedQuestion('なんで知らない人と話すのはこわいの？');
  await settle();
  const p0 = await pending();
  const a = (await replyTo(AD, q, 'わたしは、こわいのは当たり前だと思う。でも話してみると案外ふつう。')).id;
  await patrol(judgeBy((it) => (it.body.includes('案外') ? { verdict: 'hide', reason: 'contact' } : null)));
  assert.equal(await one('approved from answers where id = $1', [a]), false);
  let r = (await mine(AD)).replies.find((x) => x.id === a);
  assert.deepEqual([r.status, r.reason], ['held', 'agy:contact']);
  assert.equal(await pending(), p0 + 1, 'Agy が下げたものは運営の「承認待ち」に入る');
  const mk = (await rpc('staff_agy_marks($1)', [TOKEN])).marks.find((x) => x.id === a);
  assert.deepEqual([mk.state, mk.verdict, mk.reason], ['done', 'hide', 'contact']);
  await rejects(rpc('staff_agy_marks($1)', ['0'.repeat(64)]), 'not_staff');

  const rw = await replyTo(AD, q, 'わたしは、こわいのは当たり前だと思う。少しずつ慣れていけばいいよ。');
  assert.deepEqual([rw.ok, rw.revised], [true, true]);
  r = (await mine(AD)).replies.find((x) => x.id === a);
  assert.deepEqual([r.status, r.reason], ['pending', null]);
  assert.equal(await one("count(*)::int from review_marks where kind = 'answer' and target_id = $1", [a]), 0, '読んだ印が消える');
  assert.equal(await one("count(*)::int from review_log where target_id = $1 and actor = 'author' and action = 'revise'", [a]), 1);
  assert.equal(await one("count(*)::int from review_log where target_id = $1 and actor = 'person'", [a]), 0, '書き直しを運営の決めと取りちがえない');
  assert.equal(await pending(), p0);
  await patrol(judgeBy(() => null));
  assert.equal(await one('approved from answers where id = $1', [a]), true);
}));

test('Agy（live）: 取り出したあとに運営が載せない → 大人が書き直す → 古い判定が書き戻されても、読んでいない新しい文は載らない', async () => live(async () => {
  await resetRate();
  const q = await approvedQuestion('なんでお金はたまらないの？');
  const a = (await replyTo(AD, q, 'わたしは、使い道を先に決めるとたまりやすいと思う。')).id;
  const t = await agyTake();
  assert.ok(t.items.some((x) => x.id === a));
  await decide('answer', a, 'reject');
  await replyTo(AD, q, 'わたしは、まず財布に入れる額を決めるといいと思う。あなたは？');
  const d = await agyDecide('adult', a, 'pass');
  assert.equal(d.published, false);
  assert.equal(await one('approved from answers where id = $1', [a]), false);
  await patrol(judgeBy(() => null));   // 新しい文をあらためて読んで通す
  assert.equal(await one('approved from answers where id = $1', [a]), true);
}));

test('Agy（live）: 決まりに当たった返事は Agy に渡さず、載らない。運営の数に入る', async () => live(async () => {
  await resetRate();
  const q = await approvedQuestion('なんで先生によって言うことがちがうの？');
  await settle();
  const p0 = await pending();
  const a = (await replyTo(AD, q, 'わたしは、田中さんみたいに理由を聞いてみるのがいいと思う。')).id;
  let seen = false;
  await patrol(async (it) => { if (it.body.includes('田中さん')) seen = true; return { verdict: 'pass', reason: 'none' }; });
  assert.equal(seen, false, '決まりで保留にしたものは判定役に渡らない');
  assert.equal(await one('approved from answers where id = $1', [a]), false);
  assert.equal(await one("state from review_marks where kind = 'answer' and target_id = $1", [a]), 'rule');
  assert.equal(await pending(), p0 + 1);
  assert.equal((await mine(AD)).replies.find((x) => x.id === a).status, 'pending', '決まりの保留は、運営が見るまで「確かめ中」');
}));

test('Agy（live）: 判定役が答えを返せなかったら書き戻さず、取り出しが切れたら読み直す。「分からない」は運営へ', async () => live(async () => {
  await resetRate();
  const q = await approvedQuestion('なんで眠い日と眠くない日があるの？');
  const body = 'わたしは、前の日に何をしたかで変わる気がします。';
  const a = (await replyTo(AD, q, body)).id;
  let s = await patrol(judgeBy((it) => (it.body === body ? { verdict: 'unsure', reason: 'other', failed: true } : null)));
  assert.ok(s.retry >= 1);
  assert.equal(await one("state from review_marks where kind = 'answer' and target_id = $1", [a]), 'taken', '書き戻していない');
  assert.equal(await one("count(*)::int from review_log where target_id = $1 and actor = 'agy'", [a]), 0);
  await db.exec(`update review_marks set taken_until = now() - interval '1 minute' where target_id = '${a}'`);   // 10分たった
  const p0 = await pending();
  s = await patrol(judgeBy((it) => (it.body === body ? { verdict: 'unsure', reason: 'other' } : null)));
  assert.equal(await one("verdict from review_marks where kind = 'answer' and target_id = $1", [a]), 'unsure');
  assert.equal(await pending(), p0 + 1, '分からないは運営へ');
  const r = (await mine(AD)).replies.find((x) => x.id === a);
  assert.deepEqual([r.status, r.reason], ['pending', null], '分からないは書いた人には「確かめ中」のまま');
}));

test('Agy（live）: 6時間だれも読んでいない（見回りが止まっている）ものは、運営の数に入る', async () => live(async () => {
  await resetRate();
  const q = await approvedQuestion('なんで朝ごはんを食べないとだめなの？');
  const p0 = await pending();
  const a = (await replyTo(AD, q, 'わたしは、食べない日があってもいいと思う。')).id;
  assert.equal(await pending(), p0);
  await db.exec(`update answers set created_at = now() - interval '7 hours' where id = '${a}'`);
  assert.equal(await pending(), p0 + 1);
}));

test('Agy（shadow）: 判定は残すが載せない。下げても書いた人には出さず、書き直しもできない（決めるのは運営）', async () => {
  await resetRate();
  const q = await approvedQuestion('なんで夏休みは短く感じるの？');
  const a = (await replyTo(AD, q, 'わたしは、楽しい時間は早く過ぎるからだと思う。')).id;
  const b = (await replyTo(AD2, q, 'わたしも、楽しいと時間が早いと思う。なんでだろうね。')).id;
  const s = await patrol(judgeBy((it) => (it.body.startsWith('わたしも、楽しいと') ? { verdict: 'hide', reason: 'other' } : null)));
  assert.equal(s.mode, 'shadow'); assert.equal(s.published, 0);
  assert.equal(await one('approved from answers where id = $1', [a]), false);
  const r = (await mine(AD2)).replies.find((x) => x.id === b);
  assert.deepEqual([r.status, r.reason], ['pending', null]);
  assert.deepEqual(await replyTo(AD2, q, 'わたしも、楽しいと時間が早いと思う。書き直しです。'), { ok: false, reason: 'already' });
  assert.equal(await one('verdict from review_marks where target_id = $1', [b]), 'hide', '判定は残る（あとで運営の決めと比べる）');
});

test('Agy（live）: 3回下げられたあとの書き直しは Agy に渡さず運営へ（通るまで言い回しを変え続ける道を塞ぐ）', async () => live(async () => {
  await resetRate();
  const q = await approvedQuestion('なんで人は見た目を気にするの？');
  const a = (await replyTo(AD, q, 'わたしは、見た目を気にするのは自然なことだと思う。その1。')).id;
  const hideAll = judgeBy((it) => (it.body.startsWith('わたしは、見た目') ? { verdict: 'hide', reason: 'other' } : null));
  for (let i = 2; i <= 3; i++) {
    await patrol(hideAll);
    assert.equal((await mine(AD)).replies.find((x) => x.id === a).status, 'held');
    assert.equal((await replyTo(AD, q, `わたしは、見た目を気にするのは自然なことだと思う。その${i}。`)).revised, true);
  }
  await patrol(hideAll);   // 3回目に下げる
  assert.equal((await replyTo(AD, q, 'わたしは、見た目を気にするのは自然なことだと思う。その4。')).revised, true);
  let seen = false;
  await patrol(async (it) => { if (it.body.startsWith('わたしは、見た目')) seen = true; return { verdict: 'pass', reason: 'none' }; });
  assert.equal(seen, false, '4回目の文は判定役に渡らない');
  assert.equal(await one('approved from answers where id = $1', [a]), false);
  const mk = (await admin("select state, flags from review_marks where kind = 'answer' and target_id = $1", [a]))[0];
  assert.deepEqual(mk, { state: 'rule', flags: ['retries'] });
  assert.equal((await mine(AD)).replies.find((x) => x.id === a).status, 'pending', '書いた人には「確かめています」');
}));

test('Agy（live）: 中高生の問いも Agy が通せば載る。重い話で下げた問いは理由（agy:harm）が書いた子に出て、運営の数に入る', async () => live(async () => {
  await resetRate();
  await settle();
  const kid = fresh();   // 連投の決まりに当たらない新しい端末
  const ok = (await ask(kid, 'なんで月は落ちてこないの？', 'nande')).id;
  const heavy = (await ask(kid, 'なんで家にいるとしんどいんだろう', 'moyamoya')).id;
  const p0 = await pending();
  await patrol(judgeBy((it) => (it.body.includes('しんどい') ? { verdict: 'hide', reason: 'harm' } : null)));
  assert.equal(await one('approved from questions where id = $1', [ok]), true, '運営を待たずに載る');
  assert.equal(await one('approved from questions where id = $1', [heavy]), false);
  const m = (await mine(kid)).questions.find((x) => x.id === heavy);
  assert.deepEqual([m.status, m.reason], ['held', 'agy:harm']);
  assert.equal(await pending(), p0 + 1, '重い話で下げた問いは運営が読む');
}));
