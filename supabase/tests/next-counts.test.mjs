// supabase/next-counts.sql: 個人を見分けない、1日ごとの数
// 本物の Supabase の代わりに PGlite で、本番と同じ順に SQL を流す（Vault・pg_net・LINE への送信だけ差し替える）。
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
const count = (e, side = '', src = '') => rpc('next_count($1, $2, $3)', [e, side, src]);
const TOKEN = 'f'.repeat(64);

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
const BASE = ['schema.sql', 'line-notify.sql', 'line-sync.sql', 'line-reactions.sql'];
const NEXT = ['web-push.sql', 'app-standalone.sql', 'staff-review.sql', 'agy-review.sql', 'proto-base.sql'];

before(async () => {
  db = new PGlite();
  await db.exec(SUPPORT);
  for (const f of BASE) await db.exec(read(f));
  await db.exec(LINE_STUB);
  for (const f of [...NEXT, 'next-counts.sql', 'next-counts.sql']) await db.exec(read(f));   // 何度流しても同じ
  const r = await rpc('staff_pair_start($1, $2)', [TOKEN, null]);
  await one('toi_staff_pair($1, $2)', [r.code, 'test']);
});

test('流す順: staff-review.sql が無ければ止まる', async () => {
  const bare = new PGlite();
  await bare.exec(SUPPORT);
  for (const f of BASE) await bare.exec(read(f));
  await assert.rejects(bare.exec(read('next-counts.sql')), /staff-review\.sql を先に/);
  await bare.close();
});

test('ブラウザ（anon）から: 表は直接読めない・書けない。運営の印が無ければ数も読めない', async () => {
  await rejects(anon('select * from next_counts'), 'permission denied');
  await rejects(anon("insert into next_counts (day, event) values (current_date, 'open')"), 'permission denied');
  await rejects(anon("update next_counts set n = 999"), 'permission denied');
  await rejects(anon('select toi_next_count_events()'), 'permission denied');
  await rejects(rpc('staff_counts($1, $2)', ['0'.repeat(64), 7]), 'not_staff');
  await rejects(rpc('staff_counts($1, $2)', ['', 7]), 'not_staff');
});

test('表に、人や端末を見分ける列が無い（日・出来事・側・入口・数・施策の群だけ）', async () => {
  const cols = (await admin(`select column_name from information_schema.columns where table_name = 'next_counts' order by ordinal_position`)).map((r) => r.column_name);
  assert.deepEqual(cols, ['day', 'event', 'side', 'src', 'n', 'arm']);
  const ecols = (await admin(`select column_name from information_schema.columns where table_name = 'next_experiments' order by ordinal_position`)).map((r) => r.column_name);
  assert.deepEqual(ecols, ['id', 'arms', 'active', 'started', 'ends'], '施策の表も、施策の名前・群・期間だけ');
});

test('+1: 同じ日・出来事・側・入口は1行にまとまる', async () => {
  await db.exec('delete from next_counts');
  assert.equal(await count('open', 'teen', 'corner-card'), true);
  assert.equal(await count('open', 'teen', 'corner-card'), true);
  assert.equal(await count('open', 'adult', ''), true);
  assert.equal(await count('q2', 'teen', 'corner-card'), true);
  const rows = await admin(`select event, side, src, n from next_counts order by event, side`);
  assert.deepEqual(rows, [{ event: 'open', side: 'adult', src: '', n: 1 }, { event: 'open', side: 'teen', src: 'corner-card', n: 2 }, { event: 'q2', side: 'teen', src: 'corner-card', n: 1 }]);
  assert.equal(await one(`day = (now() at time zone 'Asia/Tokyo')::date from next_counts limit 1`), true, '日本時間の日付で数える');
});

test('知らない出来事は捨てる。側と入口は、決まった形でなければ空にする（好きな文字を表に入れさせない）', async () => {
  await db.exec('delete from next_counts');
  for (const bad of ['', 'OPEN', 'drop table', 'open ', null]) assert.equal(await count(bad), false, String(bad));
  assert.equal(await one('count(*)::int from next_counts'), 0);
  await count('open', 'staff', 'やまだ たろう');
  await count('open', "teen'; --", 'https://example.com/?a=1');
  await count('open', 'teen', 'a'.repeat(25));
  await count('open', 'teen', 'Corner-Card');
  const rows = await admin(`select side, src, n from next_counts order by side, src`);
  assert.deepEqual(rows, [{ side: '', src: '', n: 2 }, { side: 'teen', src: '', n: 1 }, { side: 'teen', src: 'corner-card', n: 1 }]);
});

test('上限: 1つの出来事は1日 5,000 まで。入口は1日 30 種類まで（超えたら other）', async () => {
  await db.exec('delete from next_counts');
  await db.exec(`insert into next_counts (day, event, side, src, n) values ((now() at time zone 'Asia/Tokyo')::date, 'open', 'teen', '', 4999)`);
  assert.equal(await count('open', 'adult'), true);
  assert.equal(await count('open', 'teen'), false, '5,000 を超えたら数えない');
  assert.equal(await count('think', 'teen'), true, 'ほかの出来事は数えられる');
  assert.equal(await one(`sum(n)::int from next_counts where event = 'open'`), 5000);
  await db.exec('delete from next_counts');
  for (let i = 0; i < 30; i++) await count('open', 'teen', 'src-' + i);
  await count('open', 'teen', 'src-new'); await count('q2', 'teen', 'src-newer'); await count('open', 'teen', 'src-3');
  assert.equal(await one(`count(distinct src)::int from next_counts`), 31, '30種類＋other');
  assert.equal(await one(`sum(n)::int from next_counts where src = 'other'`), 2);
  assert.equal(await one(`n from next_counts where src = 'src-3' and event = 'open'`), 2, '前からある入口は、そのまま数える');
});

test('運営が読む: 直近の日数ぶんだけ。古い日は入らない', async () => {
  await db.exec('delete from next_counts');
  await db.exec(`insert into next_counts (day, event, side, src, n) values
    ((now() at time zone 'Asia/Tokyo')::date - 40, 'open', '', '', 9), ((now() at time zone 'Asia/Tokyo')::date - 6, 'open', 'teen', 'card', 3)`);
  await count('q_open', 'teen', 'card');
  const d7 = await rpc('staff_counts($1, $2)', [TOKEN, 7]);
  assert.deepEqual(d7.rows.map((r) => [r.event, r.side, r.src, r.n]), [['open', 'teen', 'card', 3], ['q_open', 'teen', 'card', 1]]);
  assert.equal((await rpc('staff_counts($1, $2)', [TOKEN, 1])).rows.length, 1);
  assert.equal((await rpc('staff_counts($1, $2)', [TOKEN, 9999])).rows.length, 3, '366日まで');
  assert.equal((await rpc('staff_counts($1)', [TOKEN])).rows.length, 2, '既定は28日');
});

test('ほかの表は触らない: 数えても、問い・返事・端末の表は増えない', async () => {
  const before = await one(`(select count(*) from questions)::int + (select count(*) from answers)::int + (select count(*) from app_devices)::int + (select count(*) from next_rate)::int`);
  await count('open', 'teen', 'card'); await count('reply', 'adult');
  assert.equal(await one(`(select count(*) from questions)::int + (select count(*) from answers)::int + (select count(*) from app_devices)::int + (select count(*) from next_rate)::int`), before);
});

// ---- 施策の群（2026-12-05）----
const countArm = (e, arm, side = '', src = '') => rpc('next_count($1, $2, $3, $4)', [e, side, src, arm]);

test('前の版（群の無い表）を流したあとに流しても、数は消えず、群の列と施策の表が足される', async () => {
  const old = new PGlite();
  await old.exec(SUPPORT);
  for (const f of BASE) await old.exec(read(f));
  await old.exec(LINE_STUB);
  for (const f of NEXT) await old.exec(read(f));
  await old.exec(read('tests/fixtures-next-counts-v1.sql'));
  await old.exec(`insert into next_counts (day, event, side, src, n) values (current_date, 'open', 'teen', 'card', 7)`);
  await old.exec(read('next-counts.sql')); await old.exec(read('next-counts.sql'));
  assert.deepEqual((await old.query(`select event, side, src, arm, n from next_counts`)).rows, [{ event: 'open', side: 'teen', src: 'card', arm: '', n: 7 }]);
  const pk = (await old.query(`select a.attname from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
                                where c.conrelid = 'next_counts'::regclass and c.contype = 'p' order by a.attname`)).rows.map((r) => r.attname);
  assert.deepEqual(pk, ['arm', 'day', 'event', 'side', 'src']);
  assert.equal((await old.query(`select count(*)::int as n from pg_proc where proname = 'next_count'`)).rows[0].n, 1, '前の3つの引数の next_count は残さない');
  await old.close();
});

test('群: 動いている施策の群だけ受ける。知らない群・止めた施策の群は、その +1 ごと捨てる', async () => {
  await db.exec('delete from next_counts; delete from next_experiments');
  assert.equal(await countArm('open', 'rr1:show'), false, 'まだ始めていない施策');
  await rpc('staff_experiment($1, $2, $3, $4)', [TOKEN, 'rr1', ['off', 'show'], true]);
  assert.equal(await countArm('open', 'rr1:show', 'teen'), true);
  assert.equal(await countArm('open', 'rr1:off', 'teen'), true);
  assert.equal(await countArm('open', 'rr1:big'), false, '施策に無い群');
  assert.equal(await countArm('open', "rr1:show'; --"), false);
  assert.equal(await count('open', 'teen'), true, '群の外の数は、今までどおり');
  const rows = await admin(`select arm, n from next_counts order by arm`);
  assert.deepEqual(rows, [{ arm: '', n: 1 }, { arm: 'rr1:off', n: 1 }, { arm: 'rr1:show', n: 1 }]);
  await rpc('staff_experiment($1, $2, $3, $4)', [TOKEN, 'rr1', ['off', 'show'], false]);
  assert.equal(await countArm('open', 'rr1:show'), false, '止めたら受けない');
  assert.equal(await one(`count(*)::int from next_counts`), 3, '止めても数は消えない');
});

test('群: 上限は群ごと（群つきの +1 が、全体の数の上限を食わない）', async () => {
  await db.exec('delete from next_counts; delete from next_experiments');
  await rpc('staff_experiment($1, $2, $3, $4)', [TOKEN, 'rr1', ['off', 'show'], true]);
  await db.exec(`insert into next_counts (day, event, side, src, arm, n) values ((now() at time zone 'Asia/Tokyo')::date, 'open', '', '', 'rr1:show', 5000)`);
  assert.equal(await countArm('open', 'rr1:show'), false);
  assert.equal(await count('open'), true);
  assert.equal(await countArm('open', 'rr1:off'), true);
});

test('施策を始める・止めるのは運営だけ。群は変えられない（変えるなら新しい名前）。だれでも読めるのは、動いている施策の名前と群だけ', async () => {
  await db.exec('delete from next_experiments');
  await rejects(rpc('staff_experiment($1, $2, $3, $4)', ['0'.repeat(64), 'rr1', ['off', 'show'], true]), 'not_staff');
  await rejects(anon(`insert into next_experiments (id, arms, active) values ('x1', '{a,b}', true)`), 'permission denied');
  await rejects(anon('select * from next_experiments'), 'permission denied');
  assert.deepEqual(await rpc('next_experiments_on()'), []);
  const r = await rpc('staff_experiment($1, $2, $3, $4, $5)', [TOKEN, 'rr1', ['off', 'show'], true, '2099-01-01']);
  assert.equal(r.active, true); assert.ok(r.started); assert.equal(r.ends, '2099-01-01');
  assert.deepEqual(await rpc('next_experiments_on()'), [{ id: 'rr1', arms: ['off', 'show'] }]);
  await rejects(rpc('staff_experiment($1, $2, $3, $4)', [TOKEN, 'rr1', ['off', 'show', 'big'], true]), 'arms_changed');
  await rejects(rpc('staff_experiment($1, $2, $3, $4)', [TOKEN, 'x2', ['ok', 'Bad Arm'], true]), 'bad_arm');
  await rejects(rpc('staff_experiment($1, $2, $3, $4)', [TOKEN, 'Bad-Id', ['a', 'b'], true]), 'check');
  await rejects(rpc('staff_experiment($1, $2, $3, $4)', [TOKEN, 'x3', ['a'], true]), 'check');
  await db.exec(`update next_experiments set ends = (now() at time zone 'Asia/Tokyo')::date - 1 where id = 'rr1'`);
  assert.deepEqual(await rpc('next_experiments_on()'), [], '終わりの日を過ぎたら、端末は振り分けない');
  const started = r.started; await rpc('staff_experiment($1, $2, $3, $4)', [TOKEN, 'rr1', ['off', 'show'], false]);
  assert.equal((await rpc('staff_counts($1, $2)', [TOKEN, 1])).experiments[0].started, started, '止めても始めた日は残る');
});

test('運営が読む: 群の列と施策の一覧も返る', async () => {
  await db.exec('delete from next_counts; delete from next_experiments');
  await rpc('staff_experiment($1, $2, $3, $4)', [TOKEN, 'rr1', ['off', 'show'], true]);
  await countArm('read_end', 'rr1:show', 'teen'); await count('read_end', 'teen');
  const d = await rpc('staff_counts($1, $2)', [TOKEN, 1]);
  assert.deepEqual(d.rows.map((r) => [r.event, r.arm, r.n]), [['read_end', '', 1], ['read_end', 'rr1:show', 1]]);
  assert.deepEqual(d.experiments.map((e) => [e.id, e.arms, e.active]), [['rr1', ['off', 'show'], true]]);
});
