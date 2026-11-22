// supabase/agy-review.sql: 載せる前の確かめを「決まり → Agy → 止めたものだけ人」にする DB の側
// （読んだ印と記録の表・見回り役の出入り口・書いた本人にだけ先に見える出し方）。
// 本物の Supabase の代わりに PGlite で schema.sql → … → staff-review.sql → agy-review.sql を流し、Vault・pg_net・LINE への送信だけ差し替える。
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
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
const rejects = (p, code) => assert.rejects(p, (e) => e.message.includes(code));
const one = async (sql, params = []) => Object.values((await admin(`select ${sql}`, params))[0] ?? {})[0];

const H = (n) => String(n).repeat(32).slice(0, 32);   // 端末の印（32 桁の 16 進）
const A = H('a'), B = H('b'), C = H('c'), D = H('d'), E = H('1'), F = H('2'), G = H('3');
const EP = (n) => `https://fcm.googleapis.com/fcm/send/agy${n}`;
const AGY = '7'.repeat(64), AGY2 = '8'.repeat(64), STRANGER = '9'.repeat(64), STAFF = 'f'.repeat(64);
const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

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
const BEFORE = ['schema.sql', 'line-notify.sql', 'line-sync.sql', 'line-reactions.sql'];

// 作った順に created_at が並ぶようにする（PGlite の時計は続けて入れると同じ時刻になることがあり、古い順が揺れる）
let tick = 0;
async function question(body = 'なぜ空は青い？', { approved = false, hash = null, nickname = null } = {}) {
  return (await admin(`insert into questions (body, approved, client_hash, nickname, created_at) values ($1, $2, $3, $4, now() + $5 * interval '1 millisecond') returning id`,
    [body, approved, hash, nickname, ++tick]))[0].id;
}
async function reply(q, body = '大人の返事です', { approved = false, hash = null, role = 'staff' } = {}) {
  return (await admin(`insert into answers (question_id, body, approved, client_hash, role_id, created_at) values ($1, $2, $3, $4, $5, now() + $6 * interval '1 millisecond') returning id`,
    [q, body, approved, hash, role, ++tick]))[0].id;
}
const setMode = (m) => db.exec(`update push_settings set value = '${m}' where key = 'agy_mode'`);
const take = (token = AGY, limit = 50) => rpc('agy_take($1, $2)', [token, limit]);
const decide = (kind, id, verdict, reason = 'none', token = AGY) => rpc('agy_decide($1, $2, $3, $4, $5)', [token, kind, id, verdict, reason]);
const staffDecide = (kind, id, action) => rpc('staff_decide($1, $2, $3, $4)', [STAFF, kind, id, action]);
const mine = (hash, q = null) => rpc('app_my_review($1, $2)', [hash, q]);
const approved = (table, id) => one(`approved from ${table} where id = $1`, [id]);
const log = async (id) => (await admin('select actor, action, reason from review_log where target_id = $1 order by id', [id]))
  .map((r) => [r.actor, r.action, r.reason].filter((x) => x != null).join(':'));
const ids = (res) => res.items.map((i) => i.id);
// 保留の箱をぜんぶ片づける（テストごとに作り直す）。読んだ印と記録も消す
const clearQueue = () => db.exec(`update answers set rejected_at = now() where not approved and rejected_at is null;
                                  update questions set rejected_at = now() where not approved and rejected_at is null;
                                  delete from review_marks; delete from review_log; delete from push_outbox;`);

before(async () => {
  db = new PGlite();
  await db.exec(SUPPORT);
  for (const f of BEFORE) await db.exec(read(f));
  await db.exec(LINE_STUB);
  await db.exec(read('web-push.sql'));
  await db.exec(read('app-standalone.sql'));
  await db.exec(read('staff-review.sql'));
  await db.exec(read('agy-review.sql'));
  await db.exec(read('agy-review.sql'));      // 何度流しても同じ
  await db.exec(read('staff-review.sql'));    // あとから流し直しても、ここで足したもの（引き金・関数）は残る
  await db.exec(read('app-standalone.sql'));
  await db.exec(`update push_settings set value = '24' where key = 'quiet_from_jst'; update push_settings set value = '0' where key = 'quiet_until_jst'`);
  await admin(`insert into staff_devices (token_hash) values ($1)`, [sha(STAFF)]);   // 運営の端末（登録の手順は staff-review のテスト）
  await one('toi_agy_register($1, $2)', [sha(AGY), '家のPC']);
});

test('流す順: staff-review.sql が無ければ止まる', async () => {
  const bare = new PGlite();
  await bare.exec(SUPPORT);
  for (const f of BEFORE) await bare.exec(read(f));
  await bare.exec(LINE_STUB);
  await bare.exec(read('web-push.sql'));
  await bare.exec(read('app-standalone.sql'));
  await assert.rejects(bare.exec(read('agy-review.sql')), /staff-review\.sql を先に/);
  await bare.close();
});

test('流し直したあとも: 引き金・設定が残る。動かし方の既定は shadow（載せるのは人）', async () => {
  const trg = (await admin(`select tgname from pg_trigger where tgname like 'review_log_%' order by 1`)).map((r) => r.tgname);
  assert.deepEqual(trg, ['review_log_answers', 'review_log_questions']);
  assert.equal(await one(`value from push_settings where key = 'agy_mode'`), 'shadow');
  assert.equal(await one('toi_agy_mode()'), 'shadow');
  await setMode('なにか');                     // 知らない値は shadow（載せない側）
  assert.equal(await one('toi_agy_mode()'), 'shadow');
  await setMode('shadow');
});

test('ブラウザ（anon）から: 表・中の関数・登録の関数には触れない', async () => {
  for (const t of ['agy_workers', 'review_marks', 'review_log']) {
    await rejects(anon(`select * from ${t}`), 'permission denied');
    await rejects(as('authenticated', `select * from ${t}`), 'permission denied');
    await rejects(anon(`delete from ${t}`), 'permission denied');
  }
  for (const f of [`toi_agy_register('${sha('x')}')`, 'toi_agy_list()', "toi_agy_unregister('all')", 'toi_agy_compare()']) {
    await rejects(anon(`select ${f}`), 'permission denied');
    await rejects(as('service_role', `select ${f}`), 'permission denied');
  }
  for (const f of ['toi_agy_mode()', `toi_agy_worker('${AGY}')`, 'toi_review_rule_pass()']) {
    await rejects(anon(`select ${f}`), 'permission denied');
  }
});

test('見回り役の登録: 渡すのは sha256 だけ。合言葉なし・違う合言葉・登録前の合言葉では何もできない。外せる', async () => {
  // 形の違うもの（大文字・短い・空）は受けない。合言葉とハッシュは形では見分けられないので、見回り役は sha256 だけを画面に出す
  for (const h of ['ABC', sha(AGY2).toUpperCase(), '', null]) await rejects(one('toi_agy_register($1)', [h]), '64 桁');
  for (const t of ['', null, 'abc', STRANGER, AGY2]) {
    await rejects(take(t), 'not_agy');
    await rejects(decide('question', '00000000-0000-0000-0000-000000000000', 'pass', 'none', t), 'not_agy');
  }
  const msg = await one('toi_agy_register($1, $2)', [sha(AGY2), '2台目']);
  assert.match(msg, /登録しました（番号 [0-9a-f]{8}）。いまの動かし方は shadow/);
  const list = await admin('select * from toi_agy_list()');
  assert.equal(list.length, 2);
  assert.ok(!JSON.stringify(list).includes(sha(AGY2)), '一覧に合言葉のハッシュを出さない');
  await take(AGY2);
  const seen = await one(`last_seen_at from agy_workers where label = '2台目'`);
  assert.ok(seen, '動いた時刻が残る（止まっていないかを見る印）');
  assert.equal(await one('toi_agy_unregister($1)', [list[1].number]), 1);
  await rejects(take(AGY2), 'not_agy');
  await rejects(one(`toi_agy_unregister('x')`), '番号');
});

test('取る: 決まりに当たったものは Agy に渡さず「決まりで保留」。返すのは本文と問いだけ。kind は question／answer／adult', async () => {
  await clearQueue();
  const pub = await question('将来ってなんで決めなきゃいけないの？', { approved: true });
  const q = await question('なんで夜は眠くなるの？', { hash: A, nickname: 'たろう' });
  const flagged = await question('090-1234-5678 に電話して', { hash: B });
  const teen = await reply(pub, 'わたしは決めなくていいと思う', { role: 'teen', hash: C });
  const adult = await reply(pub, '大人もまだ決めていません', { role: 'staff' });
  const unknownRole = await reply(pub, '立場の無い返事', { role: null });
  const res = await take();
  assert.equal(res.mode, 'shadow');
  assert.deepEqual(ids(res), [q, teen, adult, unknownRole]);
  assert.deepEqual(res.items.map((i) => i.kind), ['question', 'answer', 'adult', 'adult']);   // 立場が分からない返事は大人として見る（厳しい側）
  assert.equal(res.items[1].question, '将来ってなんで決めなきゃいけないの？');
  for (const i of res.items) {
    assert.deepEqual(Object.keys(i).sort(), i.kind === 'question' ? ['body', 'created_at', 'id', 'kind'] : ['body', 'created_at', 'id', 'kind', 'question']);
  }
  assert.ok(!JSON.stringify(res).includes('たろう'), 'ニックネームを渡さない');
  assert.ok(!JSON.stringify(res).includes(A), '端末の印を渡さない');
  // 決まりで保留: 印と記録が残り、人の一覧（staff_queue）にはそのまま残る
  assert.deepEqual(await log(flagged), ['rule:hide']);
  assert.deepEqual(await one(`flags from review_marks where target_id = $1`, [flagged]), ['contact']);
  const queue = await rpc('staff_queue($1)', [STAFF]);
  assert.ok(queue.items.some((i) => i.id === flagged));
  // 決まりで保留にしたものに判定を書いても何も変わらない
  const r = await decide('question', flagged, 'pass');
  assert.deepEqual([r.changed, r.why], [false, 'rule']);
  assert.equal(await approved('questions', flagged), false);
});

test('取る: 取り出したものは10分のあいだ次の回に出ない。落ちて書き戻さなければ、10分後にまた出る', async () => {
  await clearQueue();
  const q1 = await question('問い1');
  const q2 = await question('問い2');
  assert.deepEqual(ids(await take(AGY, 1)), [q1]);
  assert.deepEqual(ids(await take()), [q2]);
  assert.deepEqual(ids(await take()), []);
  await db.exec(`update review_marks set taken_until = now() - interval '1 second' where target_id = '${q1}'`);
  assert.deepEqual(ids(await take()), [q1]);
  // 人がその間に決めたもの・載せない印のものは出ない
  await staffDecide('question', q1, 'reject');
  await db.exec(`update review_marks set taken_until = now() - interval '1 second'`);
  assert.deepEqual(ids(await take()), [q2]);
});

test('off: 見回り役に何も渡さない（人の承認だけに戻せる）', async () => {
  await clearQueue();
  await question('off のときの問い');
  await setMode('off');
  try {
    const res = await take();
    assert.deepEqual([res.mode, res.items], ['off', []]);
    assert.equal(await one('count(*)::int from review_marks'), 0);
  } finally { await setMode('shadow'); }
});

test('shadow: Agy の判定は残るが載せない。載せるのは人。2回目の判定は何も変えない', async () => {
  await clearQueue();
  const q = await question('なんで勉強するの？');
  await take();
  const r = await decide('question', q, 'pass');
  assert.deepEqual([r.changed, r.verdict, r.mode, r.published], [true, 'pass', 'shadow', false]);
  assert.equal(await approved('questions', q), false);
  assert.equal(await one(`state from review_marks where target_id = $1`, [q]), 'done');
  // 2回目（同じでも違っても）は効かない
  const again = await decide('question', q, 'hide', 'attack');
  assert.deepEqual([again.changed, again.why], [false, 'done']);
  assert.equal(await one(`verdict from review_marks where target_id = $1`, [q]), 'pass');
  // 読んだものは次の回に出ない。人の一覧には残る
  assert.deepEqual(ids(await take()), []);
  assert.ok((await rpc('staff_queue($1)', [STAFF])).items.some((i) => i.id === q));
  await staffDecide('question', q, 'approve');
  assert.deepEqual(await log(q), ['agy:pass:none', 'person:approve']);
});

test('live: Agy が通すと載る（いまある引き金が「載りました」を知らせる）。記録は Agy の1行だけ', async () => {
  await clearQueue();
  await setMode('live');
  try {
    const pub = await question('好きってなに？', { approved: true });
    await anon('select save_push($1, $2, $3, $4, true)', [EP(1), 'BPk-abc_1', 'au_th-1', D]);
    const ans = await rpc('app_answer($1, $2, $3, $4)', [D, pub, 'ずっと考えてしまうこと', true]);
    assert.equal(ans.ok, true);
    const a = await one(`answer_id from app_notes where id = $1`, [ans.note_id]);
    const res = await take();
    assert.deepEqual(res.items.map((i) => [i.kind, i.id]), [['answer', a]]);
    const r = await decide('answer', a, 'pass');
    assert.deepEqual([r.published, r.mode], [true, 'live']);
    assert.equal(await approved('answers', a), true);
    assert.ok(await one('approved_at is not null from answers where id = $1', [a]));
    assert.deepEqual((await admin('select kind from push_outbox')).map((x) => x.kind), ['published']);
    assert.deepEqual(await log(a), ['agy:pass:none']);
    assert.equal(await one(`mode from review_log where target_id = $1`, [a]), 'live');
    // 公開ビューに出る
    assert.equal(await one('count(*)::int from public_answers where id = $1', [a]), 1);
  } finally { await setMode('shadow'); }
});

test('live でも: 下げる・分からないは保留の箱に残る（人へ）。消さない・載せない印も付けない', async () => {
  await clearQueue();
  await setMode('live');
  try {
    const q1 = await question('〇〇がうざい。みんなで無視しよう');
    const q2 = await question('よく分からない問い');
    const q3 = await question('理由の食い違い');
    await take();
    assert.deepEqual([(await decide('question', q1, 'hide', 'attack')).published, (await decide('question', q2, 'unsure', 'none')).published], [false, false]);
    // pass なのに理由あり → 形の崩れとして unsure
    const odd = await decide('question', q3, 'pass', 'attack');
    assert.deepEqual([odd.verdict, odd.reason, odd.published], ['unsure', 'other', false]);
    for (const q of [q1, q2, q3]) {
      assert.deepEqual(await admin('select approved, rejected_at from questions where id = $1', [q]), [{ approved: false, rejected_at: null }]);
    }
    assert.deepEqual(await log(q2), ['agy:unsure:other']);
    const queue = (await rpc('staff_queue($1)', [STAFF])).items.map((i) => i.id);
    for (const q of [q1, q2, q3]) assert.ok(queue.includes(q));
    // 決まった形でない値は断る
    const q4 = await question('形の確かめ');
    await take();
    await rejects(decide('question', q4, 'publish'), 'bad_verdict');
    await rejects(decide('question', q4, 'hide', 'ugly'), 'bad_reason');
    await rejects(decide('note', q4, 'pass'), 'bad_kind');
    assert.equal(await one(`state from review_marks where target_id = $1`, [q4]), 'taken');
  } finally { await setMode('shadow'); }
});

test('live でも: 人が先に決めたもの・取り出していないものは変えない（判定は比べるために残す）', async () => {
  await clearQueue();
  await setMode('live');
  try {
    const q1 = await question('人が先に載せない、にした問い');
    const q2 = await question('取り出していない問い');
    await take();
    await staffDecide('question', q1, 'reject');
    const r = await decide('question', q1, 'pass');
    assert.deepEqual([r.changed, r.published, r.decided_by_person], [true, false, true]);
    assert.equal(await approved('questions', q1), false);
    assert.deepEqual(await log(q1), ['person:reject', 'agy:pass:none']);
    await db.exec(`delete from review_marks where target_id = '${q2}'`);
    const r2 = await decide('question', q2, 'pass');
    assert.deepEqual([r2.changed, r2.why], [false, 'not_taken']);
    assert.equal(await approved('questions', q2), false);
  } finally { await setMode('shadow'); }
});

test('live でも: 決まりを通らずに取り出されたもの（決まりを当てたあと・取り出す前に入った投稿）は、通しても載らない', async () => {
  await clearQueue();
  await setMode('live');
  try {
    const q = await question('LINEのIDはtoi_post12 だよ', { nickname: 'すり抜け' });
    const pub = await question('すり抜けの確かめ', { approved: true });
    const a = await reply(pub, '090-1234-5678 に電話して', { role: 'teen' });
    // 取り出しの印だけを直接付ける（決まりの印が付く前に取り出された状態）
    await admin(`insert into review_marks (kind, target_id, state, taken_until) values ('question', $1, 'taken', now() + interval '10 minutes'),
                 ('answer', $2, 'taken', now() + interval '10 minutes')`, [q, a]);
    const r = await decide('question', q, 'pass');
    assert.deepEqual([r.changed, r.published, r.flags], [true, false, ['contact']]);
    assert.equal((await decide('answer', a, 'pass')).published, false);
    assert.equal(await approved('questions', q), false);
    assert.equal(await approved('answers', a), false);
    assert.deepEqual(await one(`flags from review_marks where target_id = $1`, [q]), ['contact']);
    const queue = (await rpc('staff_queue($1)', [STAFF])).items.map((i) => i.id);
    assert.ok(queue.includes(q) && queue.includes(a), '人の一覧に残る');
  } finally { await setMode('shadow'); }
});

test('記録: 人の決め（載せる・載せない・取り消す・取り下げ）を残す。本文は写さない', async () => {
  await clearQueue();
  const q = await question('記録に本文を写さないかの問い');
  await staffDecide('question', q, 'reject');
  await staffDecide('question', q, 'restore');
  await staffDecide('question', q, 'approve');
  await db.exec(`update questions set approved = false where id = '${q}'`);   // Table Editor で取り下げ
  assert.deepEqual(await log(q), ['person:reject', 'person:restore', 'person:approve', 'person:unpublish']);
  const cols = (await admin(`select column_name from information_schema.columns where table_name in ('review_log', 'review_marks')`)).map((r) => r.column_name);
  assert.ok(!cols.includes('body'));
  assert.ok(!JSON.stringify(await admin('select * from review_log')).includes('本文を写さない'));
});

test('比べる（toi_agy_compare）: shadow の間の Agy の判定と人の決めを並べる', async () => {
  await clearQueue();
  const ok = await question('合う問い');
  const ng = await question('ずれる問い');
  const hid = await question('下げて人も載せない問い');
  const uns = await question('分からない問い');
  const wait = await question('人がまだの問い');
  await take();
  await decide('question', ok, 'pass');
  await decide('question', ng, 'pass');
  await decide('question', hid, 'hide', 'personal');
  await decide('question', uns, 'unsure', 'other');
  await decide('question', wait, 'pass');
  await staffDecide('question', ok, 'approve');
  await staffDecide('question', ng, 'reject');
  await staffDecide('question', hid, 'reject');
  await staffDecide('question', uns, 'approve');
  const rows = Object.fromEntries((await admin('select * from toi_agy_compare()')).map((r) => [r.target_id, r]));
  assert.deepEqual([ok, ng, hid, uns, wait].map((id) => rows[id].agree), [true, false, true, null, null]);
  assert.equal(rows[wait].person_action, null);
  assert.equal(rows[hid].agy_reason, 'personal');
});

test('書いた本人にだけ: まだ載っていない自分の問いと答えが、状態つきで見える。ほかの端末・公開ビューには出ない', async () => {
  await clearQueue();
  const pub = await question('なんで人は嘘をつくの？', { approved: true });
  const myQ = await question('わたしの問い', { hash: E });
  const ans = await rpc('app_answer($1, $2, $3, $4)', [E, pub, 'わたしの答え', true]);
  const a = await one(`answer_id from app_notes where id = $1`, [ans.note_id]);
  let list = await mine(E);
  assert.deepEqual(list.map((i) => [i.kind, i.id, i.status]).sort(), [['answer', a, 'checking'], ['question', myQ, 'checking']].sort());
  assert.equal(list.find((i) => i.kind === 'answer').question_id, pub);
  // その問いのぶんだけ
  assert.deepEqual((await mine(E, pub)).map((i) => i.id), [a]);
  // ほかの端末・公開ビュー・anon の直接の読みには出ない。返事の数も増えない
  assert.deepEqual(await mine(G), []);
  assert.deepEqual(await mine(G, pub), []);
  assert.equal(await one('count(*)::int from public_answers where id = $1', [a]), 0);
  assert.equal((await anon('select answer_count from public_questions where id = $1', [pub]))[0].answer_count, 0);
  assert.deepEqual(await anon('select id from answers where id = $1', [a]), []);
  assert.deepEqual(await anon('select id from questions where id = $1', [myQ]), []);
  // Agy が下げた → held と理由の種類。人が載せない → not_published。載ったら返さない
  await take();
  await decide('answer', a, 'hide', 'contact');
  await decide('question', myQ, 'pass');
  list = await mine(E);
  assert.deepEqual(list.find((i) => i.id === a), { ...list.find((i) => i.id === a), status: 'held', reason: 'contact' });
  assert.equal(list.find((i) => i.id === myQ).status, 'checking');   // shadow の間の「通す」は、人が載せるまで確かめ中
  await staffDecide('answer', a, 'reject');
  assert.deepEqual([(await mine(E, pub))[0].status, (await mine(E, pub))[0].reason], ['not_published', null]);
  await staffDecide('question', myQ, 'approve');
  assert.deepEqual((await mine(E)).map((i) => i.id), [a]);
  // 引き継ぎで結んだアプリの印からも見える（toi_app_hashes）
  await admin('insert into push_hash_links (from_hash, to_hash) values ($1, $2)', [E, F]);
  assert.deepEqual((await mine(F)).map((i) => i.id), [a]);
  // 印の形でないものは断る
  await rejects(mine('line'), 'bad_client_hash');
  await rejects(mine(null), 'bad_client_hash');
});

test('判定役（scripts/agy-review/judge.mjs）があれば、言葉の一覧が DB の決まりと同じ', async (t) => {
  const judgePath = path.join(dir, '..', '..', 'scripts', 'agy-review', 'judge.mjs');
  if (!fs.existsSync(judgePath)) return t.skip('judge.mjs はこの PC に無い（Git に入れていない）');
  const { VERDICTS, REASONS, KINDS } = await import(pathToFileURL(judgePath).href);
  const check = async (table, col) => (await one(`pg_get_constraintdef(c.oid) from pg_constraint c join pg_class r on r.oid = c.conrelid
    where r.relname = '${table}' and pg_get_constraintdef(c.oid) like '%${col}%' and c.contype = 'c'`)).match(/'([a-z]+)'/g).map((s) => s.slice(1, -1));
  assert.deepEqual((await check('review_marks', 'verdict')).sort(), [...VERDICTS].sort());
  assert.deepEqual((await check('review_marks', 'reason')).sort(), [...REASONS].sort());
  // 取り出しが返す kind は、判定役が受け取れる言葉だけ
  await clearQueue();
  const pub = await question('kind の確かめ', { approved: true });
  await reply(pub, '中高生の答え', { role: 'teen' });
  await reply(pub, '大人の返事');
  await question('問い');
  for (const i of (await take()).items) assert.ok(KINDS.includes(i.kind), i.kind);
});
