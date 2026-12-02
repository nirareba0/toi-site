// scripts/staff-pc.mjs（運営の承認をこの PC でさばく）を、PGlite を相手に確かめる。
// 本物の Supabase の代わりに、本番と同じ順に SQL を流す（proto-base.test.mjs と同じ下ごしらえ）。Agy は呼ばない。
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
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
const anonRpc = async (sql, params) => (await as('anon', `select ${sql} as r`, params))[0].r;
const one = async (sql, params = []) => Object.values((await admin(`select ${sql}`, params))[0] ?? {})[0];
// スクリプトが呼ぶ形（関数名と名前つきの引数）を、anon の役で流す
const rpc = (fn, args) => {
  const keys = Object.keys(args);
  return anonRpc(`${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')})`, keys.map((k) => args[k]));
};

const PC = 'e'.repeat(64);
const AGY = '7'.repeat(64);
const sha = (t) => createHash('sha256').update(t).digest('hex');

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

const staffPc = await import(pathToFileURL(path.join(dir, '..', '..', 'scripts', 'staff-pc.mjs')).href);
const { runOnce } = await import(pathToFileURL(path.join(dir, '..', '..', 'scripts', 'agy-worker.mjs')).href);
const { readQueue, decide, resolveId, planNotice, pcNotice, formatQueue, FAIL_RUNS } = staffPc;
const patrol = (pick) => runOnce({ rpc, token: AGY, limit: 50, judge: async (it) => pick(it) ?? { verdict: 'pass', reason: 'none' } });
const ask = async (body) => (await anonRpc('next_ask($1, $2, $3, $4)', [randomBytes(16).toString('hex'), body, 'moyamoya', false])).id;
const setMode = (m) => db.exec(`update push_settings set value = '${m}' where key = 'agy_mode'`);
const approved = async (id) => one('approved from questions where id = $1', [id]);

before(async () => {
  db = new PGlite();
  await db.exec(SUPPORT);
  for (const f of ['schema.sql', 'line-notify.sql', 'line-sync.sql', 'line-reactions.sql']) await db.exec(read(f));
  await db.exec(LINE_STUB);
  for (const f of ['web-push.sql', 'app-standalone.sql', 'staff-review.sql', 'agy-review.sql', 'proto-base.sql']) await db.exec(read(f));
  await one('toi_agy_register($1, $2)', [sha(AGY), 'test']);
});

test('登録する前: 一覧は「未登録」と言い、載せることはできない', async () => {
  const v = await readQueue({ rpc, token: PC });
  assert.equal(v.staff, false);
  assert.match(formatQueue(v), /--register/);
  await assert.rejects(decide({ rpc, token: PC, prefix: 'abcd', action: 'approve' }), /登録されていません/);
});

test('登録: --register と同じ呼び方でコードが出て、SQL Editor の1行で運営になる（スマホは要らない）', async () => {
  const r = await rpc('staff_pair_start', { p_token: PC, p_client_hash: null });
  assert.equal(r.ok, true);
  assert.match(r.code, /^\d{6}$/);
  assert.equal((await readQueue({ rpc, token: PC })).waiting, true);
  await one('toi_staff_pair($1, $2)', [r.code, 'この PC']);
  const v = await readQueue({ rpc, token: PC });
  assert.equal(v.staff, true);
});

test('live: Agy が下げたものだけが「運営が読むもの」に出て、通したものは出ない。PC から載せられる', async () => {
  await setMode('live');
  try {
    const ok = await ask('なんで冬は朝起きるのがつらいの？');
    const bad = await ask('なんでみんな冷たいの？ちょっと試しの文');
    // 見回り: bad だけ下げ、ほかは通す
    await patrol((it) => (it.body.includes('試しの文') ? { verdict: 'hide', reason: 'other' } : null));
    assert.equal(await approved(ok), true, 'Agy が通したものは載る');
    const v = await readQueue({ rpc, token: PC });
    const ids = v.items.map((it) => it.id);
    assert.ok(ids.includes(bad), '下げたものは出る');
    assert.ok(!ids.includes(ok), '載ったものは出ない');
    assert.equal(v.pending, v.items.length, 'DB の数（toi_review_pending）と並べた数が同じ');
    const shown = v.items.find((it) => it.id === bad);
    assert.equal(staffPc.markWords(shown.mark, v.mode), 'Agy が下げた（その他）');
    assert.match(formatQueue(v), /試しの文/);
    // 人が PC から載せる
    const d = await decide({ rpc, token: PC, prefix: String(bad).slice(0, 8), action: 'approve' });
    assert.equal(d.changed, true);
    assert.equal(await approved(bad), true);
    assert.ok(!(await readQueue({ rpc, token: PC })).items.some((it) => it.id === bad));
  } finally { await setMode('shadow'); }
});

test('live: 6時間だれも読んでいないもの（見回りが止まっている）は出る。読みかけで新しいものは出ない', async () => {
  await setMode('live');
  try {
    await patrol(() => null);   // ほかのテストの残りを読み終えておく
    const old = await ask('なんで勉強するの？（古い）');
    const fresh = await ask('なんで勉強するの？（新しい）');
    await db.query("update questions set created_at = now() - interval '7 hours' where id = $1", [old]);
    const v = await readQueue({ rpc, token: PC });
    assert.ok(v.items.some((it) => it.id === old));
    assert.ok(!v.items.some((it) => it.id === fresh));
    assert.equal(v.pending, v.items.length);
    assert.equal(staffPc.markWords(v.items.find((it) => it.id === old).mark, v.mode), 'Agy がまだ読めていない（6時間以上）');
    // --all なら新しいものも出て、人が先に「載せない」にできる
    const all = await readQueue({ rpc, token: PC, all: true });
    assert.ok(all.items.some((it) => it.id === fresh));
    const d = await decide({ rpc, token: PC, prefix: String(fresh).slice(0, 8), action: 'reject' });
    assert.equal(d.changed, true);
    assert.ok(await one('rejected_at is not null from questions where id = $1', [fresh]));
    await decide({ rpc, token: PC, prefix: String(fresh).slice(0, 8), action: 'restore' }).catch(() => {});
  } finally { await setMode('shadow'); }
});

test('shadow: 載っていないもの全部が運営の番（いままでどおり）', async () => {
  const q = await ask('なんで夜は静かなの？');
  const v = await readQueue({ rpc, token: PC });
  assert.equal(v.mode, 'shadow');
  assert.ok(v.items.some((it) => it.id === q));
  assert.equal(v.pending, v.items.length);
});

test('id の頭: 短すぎ・無い・2件以上は止まる。決め方の言葉もしぼる', async () => {
  const items = [{ id: 'abcd1234-0000' }, { id: 'abcd5678-0000' }, { id: 'ffff0000-0000' }];
  assert.throws(() => resolveId(items, 'ab'), /4けた以上/);
  assert.throws(() => resolveId(items, 'abcd'), /2 件/);
  assert.throws(() => resolveId(items, '9999'), /ありません/);
  assert.equal(resolveId(items, 'FFFF0000').id, 'ffff0000-0000');
  await assert.rejects(decide({ rpc, token: PC, prefix: 'ffff0000', action: 'delete' }), /approve/);
});

test('知らせ: 運営が読むものが増えたら出す。同じ数なら12時間あける。0 なら出さない', () => {
  const t0 = Date.parse('2026-12-02T10:00:00Z');
  const ok = { ok: true, taken: 0, decided: 0, retry: 0 };
  let r = planNotice({}, { run: ok, pending: 0 }, t0);
  assert.equal(r.toasts.length, 0);
  r = planNotice(r.state, { run: ok, pending: 2 }, t0 + 60e3);
  assert.equal(r.toasts.length, 1);
  assert.match(r.toasts[0].title, /2 件/);
  r = planNotice(r.state, { run: ok, pending: 2 }, t0 + 3600e3);
  assert.equal(r.toasts.length, 0, '同じ数なら出さない');
  r = planNotice(r.state, { run: ok, pending: 3 }, t0 + 2 * 3600e3);
  assert.equal(r.toasts.length, 1, '増えたら出す');
  r = planNotice(r.state, { run: ok, pending: 3 }, t0 + 15 * 3600e3);
  assert.equal(r.toasts.length, 1, '12時間たったらもう一度');
  r = planNotice(r.state, { run: ok, pending: null }, t0 + 40 * 3600e3);
  assert.equal(r.toasts.length, 0, '未登録（数なし）なら数の知らせは出さない');
  for (const t of [planNotice({}, { run: ok, pending: 5 }, t0).toasts[0]]) {
    assert.ok(!/[問返]い?の?本文/.test(t.body), '本文は載せない');
  }
});

test('知らせ: 判定が3回続けて落ちたら出す（2026-12-02 の止まり方）。直ったら数え直す', () => {
  const t0 = Date.parse('2026-12-02T10:00:00Z');
  const fail = { ok: true, taken: 1, decided: 0, retry: 1 };
  let s = {};
  const seen = [];
  for (let i = 0; i < FAIL_RUNS + 2; i++) {
    const r = planNotice(s, { run: fail, pending: null }, t0 + i * 600e3);
    s = r.state; seen.push(r.toasts.length);
  }
  assert.deepEqual(seen, [0, 0, 1, 0, 0], '3回目で1度だけ');
  const later = planNotice(s, { run: fail, pending: null }, t0 + 7 * 3600e3);
  assert.equal(later.toasts.length, 1, '落ち続けていれば6時間後にもう一度');
  const fixed = planNotice(later.state, { run: { ok: true, taken: 1, decided: 1, retry: 0 }, pending: null }, t0 + 8 * 3600e3);
  assert.equal(fixed.state.failRuns, 0);
  const crashed = [1, 2, 3].map((i) => (s = planNotice(i === 1 ? fixed.state : s, { run: { ok: false }, pending: null }, t0 + (9 + i) * 3600e3).state));
  assert.equal(crashed[2].failRuns, 3, '見回りそのものが止まった回も数える');
  assert.equal(planNotice({}, { run: { ok: true, taken: 0, decided: 0, retry: 0 }, pending: null }, t0).state.failRuns, 0, '何も無い回は落ちたことにしない');
});

test('知らせ: pcNotice は状態をファイルに残し、本文を書かない', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'staff-pc-')), 'pc-notice.json');
  const shown = [];
  const prev = process.env.TOI_STAFF_TOKEN;
  process.env.TOI_STAFF_TOKEN = PC;
  try {
    await setMode('shadow');
    await ask('なんでポストの知らせの確かめ');
    const r = await pcNotice({ rpc, run: { ok: true, taken: 0, decided: 0, retry: 0 }, file, show: (t) => shown.push(t) });
    assert.ok(r.state.pending > 0);
    assert.equal(shown.length, 1);
    const saved = fs.readFileSync(file, 'utf8');
    assert.ok(!saved.includes('知らせの確かめ'), 'ファイルに本文が無い');
    const again = await pcNotice({ rpc, run: { ok: true, taken: 0, decided: 0, retry: 0 }, file, show: (t) => shown.push(t) });
    assert.equal(again.toasts.length, 0, '同じ数なら2度目は出ない');
  } finally {
    if (prev === undefined) delete process.env.TOI_STAFF_TOKEN; else process.env.TOI_STAFF_TOKEN = prev;
  }
});
