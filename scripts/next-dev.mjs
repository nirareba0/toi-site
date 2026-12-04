// 次の版（web/next/）を、この PC の中だけで動かす道具。本番の Supabase には一切つながない。
// PGlite に本番と同じ順で SQL を流し、web/next/ が呼ぶ /rest/v1/rpc/<関数> を「anon の役」で実行して返す。
// 使い方: node scripts/next-dev.mjs [port]   → http://127.0.0.1:8796/（2026-11-30 に新しい画面をトップへ移した。前の画面は /classic.html）
//   運営の端末: 起動時に印 'e'×64 を登録しておく（ブラウザで localStorage['toi.staff_token'] に入れる）
//   確かめ用: GET /__dev/outbox（届くはずの知らせ）・POST /__dev/sql（管理者で SQL。この PC の中だけ）
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.argv[2] || 8796);
const read = (f) => fs.readFileSync(path.join(root, 'supabase', f), 'utf8').replace(/^create extension .*$/gm, '');
export const STAFF_TOKEN = 'e'.repeat(64);
export const AGY_TOKEN = '7'.repeat(64);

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
// 見本の問い（この PC の中だけ）。借りた問い2つと、問いを書いた子がいる問い（端末の印は見本）
const SEED = `
  insert into questions (body, approved, source, credit, theme_id) values
    ('なぜ人は旅をするのか', true, 'podcast', 'ラジオ番組', 'ikikata'),
    ('好きなことを仕事にするのは、だめなの？', true, 'paper', null, 'ikikata');
  insert into questions (body, feel, approved, client_hash, source) values
    ('なんで夜になると、考えごとが増えるんだろう', 'fuan', true, '0123456789abcdef0123456789abcdef', 'web'),
    ('なんで休みの日も、つかれてるんだろう', 'tsukare', true, '0123456789abcdef0123456789abcdef', 'web');
  insert into answers (question_id, body, role_id, approved)
    select id, 'わたしは好きなことを仕事にして、半分は正解、半分は迷い中です。あなたはどうしたい？', 'staff', true from questions where body like '好きなこと%';
`;

const db = new PGlite();
await db.exec(SUPPORT);
for (const f of ['schema.sql', 'line-notify.sql', 'line-sync.sql', 'line-reactions.sql']) await db.exec(read(f));
await db.exec(LINE_STUB);
for (const f of ['web-push.sql', 'app-standalone.sql', 'staff-review.sql', 'agy-review.sql', 'proto-base.sql', 'next-counts.sql']) await db.exec(read(f));
// 見回り役（Agy）: 合言葉 '7'×64 を登録し、動かし方は環境変数 AGY_MODE（既定 live）。node scripts/agy-worker.mjs --once --api http://localhost:8796 を AGY_REVIEW_TOKEN=7…7 で回す
await db.query("select toi_agy_register(encode(sha256(convert_to($1, 'UTF8')), 'hex'), 'dev')", [AGY_TOKEN]);
await db.query("update push_settings set value = $1 where key = 'agy_mode'", [process.env.AGY_MODE || 'live']);
await db.exec(`update push_settings set value = '24' where key = 'quiet_from_jst'; update push_settings set value = '0' where key = 'quiet_until_jst'`);
await db.exec(SEED);
{
  const r = (await db.query(`select staff_pair_start($1, null) as r`, [STAFF_TOKEN])).rows[0].r;
  await db.query(`select toi_staff_pair($1, 'dev')`, [r.code]);
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon' };
const body = (req) => new Promise((ok) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => ok(b)); });
const send = (res, code, obj, type = 'application/json') => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(typeof obj === 'string' || Buffer.isBuffer(obj) ? obj : JSON.stringify(obj)); };

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const m = url.pathname.match(/^\/rest\/v1\/rpc\/([a-z_]+)$/);
    if (m && req.method === 'POST') {
      const args = JSON.parse((await body(req)) || '{}');
      const keys = Object.keys(args).filter((k) => /^p_[a-z_]+$/.test(k));
      const sql = `select ${m[1]}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`;
      await db.exec('set role anon');
      try { const r = await db.query(sql, keys.map((k) => args[k])); return send(res, 200, r.rows[0].r); }
      catch (e) { return send(res, 400, { message: e.message }); }
      finally { await db.exec('reset role'); }
    }
    if (url.pathname === '/__dev/outbox') return send(res, 200, (await db.query('select endpoint, kind from push_outbox order by id')).rows);
    if (url.pathname === '/__dev/sql' && req.method === 'POST') {
      const { sql, params = [] } = JSON.parse(await body(req));
      try { return send(res, 200, (await db.query(sql, params)).rows); } catch (e) { return send(res, 400, { message: e.message }); }
    }
    if (url.pathname === '/js/config.js') {
      return send(res, 200, `export const SUPABASE_URL = "http://${req.headers.host}";\nexport const SUPABASE_ANON_KEY = "dev-anon-key";\n`, TYPES['.js']);
    }
    let p = decodeURIComponent(url.pathname); if (p.endsWith('/')) p += 'index.html';
    const file = path.join(root, 'web', p);
    if (!file.startsWith(path.join(root, 'web')) || !fs.existsSync(file)) return send(res, 404, 'not found', 'text/plain');
    send(res, 200, fs.readFileSync(file), TYPES[path.extname(file)] || 'application/octet-stream');
  } catch (e) { send(res, 500, { message: String(e) }); }
}).listen(port, '127.0.0.1', () => console.log(`next-dev: http://127.0.0.1:${port}/  (staff token ${STAFF_TOKEN.slice(0, 4)}…)`));
