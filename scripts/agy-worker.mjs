#!/usr/bin/env node
// 載せる前の確かめ（Agy）の見回り役。手元の PC で動かす（設計: AIOS core/projects/toi-corner/specs/agy-review-design-20261114.md §4・§6 の 3）。
//
//   node scripts/agy-worker.mjs --register        合言葉を作って Windows の資格情報に入れ、DB に登録する1行（sha256 だけ）を出す
//   node scripts/agy-worker.mjs --once            未読を取って判定し、書き戻す（1回）
//   node scripts/agy-worker.mjs --loop 600        10分おきに繰り返す（止めるときは Ctrl+C）
//   オプション: --api <URL>（既定は web/js/config.js の接続先）・--limit <件数>（既定 10）
//
// 守ること:
// - 合言葉は Windows の資格情報（または環境変数 AGY_REVIEW_TOKEN）にだけ置く。Git・Drive・画面に出さない。DB はハッシュだけ持つ
// - 呼べるのは agy_take（未読を取る）と agy_decide（判定を書き戻す）だけ。消す・書き換えるはできない（DB の側で決まっている）
// - 判定役（judge.mjs）が答えを返せなかった（時間切れ・落ちた・形が崩れた）ときは書き戻さない。取り出しは10分で切れ、次の回にもう一度読む。
//   書き戻すのは、Agy が本当に「分からない」と言ったときだけ（それは運営へ回る）
// - 判定役の本体（Agy に渡す指示の文）は公開リポジトリに入れていない（scripts/agy-review/judge.mjs・.git/info/exclude）。無ければ止まる
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CRED = { resource: 'nandepost-agy-review', user: 'worker' };

/** 1回の見回り。rpc(関数名, 引数) と judge(item) を外から渡す（テストと試しの DB では Agy を呼ばずに回せる） */
export async function runOnce({ rpc, judge, token, limit = 10, concurrency = 3, log = () => {} }) {
  const took = await rpc('agy_take', { p_token: token, p_limit: limit });
  const items = took?.items ?? [];
  const sum = { mode: took?.mode ?? '?', taken: items.length, decided: 0, published: 0, retry: 0, verdicts: {} };
  let i = 0;
  async function lane() {
    while (i < items.length) {
      const it = items[i++];
      let res;
      try { res = await judge({ kind: it.kind, body: it.body, question: it.question ?? '' }); }
      catch { res = { failed: true }; }
      if (!res || res.failed || res.odd) { sum.retry++; log(`  もう一度読む ${it.kind} ${String(it.id).slice(0, 8)}`); continue; }
      const d = await rpc('agy_decide', { p_token: token, p_kind: it.kind, p_id: it.id, p_verdict: res.verdict, p_reason: res.reason });
      sum.decided++;
      sum.verdicts[res.verdict] = (sum.verdicts[res.verdict] ?? 0) + 1;
      if (d?.published) sum.published++;
      log(`  ${res.verdict}${res.reason && res.reason !== 'none' ? `（${res.reason}）` : ''}${d?.published ? ' → 載せた' : ''} ${it.kind} ${String(it.id).slice(0, 8)}`);
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, lane));
  return sum;
}

/** Supabase の rpc を anon の鍵で呼ぶ */
export function makeRpc(api, key) {
  return async (fn, args) => {
    const res = await fetch(`${api.replace(/\/$/, '')}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${fn}: ${res.status} ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : null;
  };
}

function readConfig() {
  const src = fs.readFileSync(path.join(ROOT, 'web', 'js', 'config.js'), 'utf8');
  const get = (k) => (src.match(new RegExp(`${k}\\s*=\\s*"([^"]+)"`)) ?? [])[1];
  return { api: get('SUPABASE_URL'), key: get('SUPABASE_ANON_KEY') };
}

// Windows の資格情報（PasswordVault）。Windows PowerShell 5.1 を使う（pwsh 7 では WinRT の型を読めない）
function ps(script, env = {}) {
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { encoding: 'utf8', env: { ...process.env, ...env }, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}
const VAULT = "[void][Windows.Security.Credentials.PasswordVault,Windows.Security.Credentials,ContentType=WindowsRuntime]; $v = New-Object Windows.Security.Credentials.PasswordVault;";
function loadToken() {
  if (process.env.AGY_REVIEW_TOKEN) return process.env.AGY_REVIEW_TOKEN;
  try {
    return ps(`${VAULT} $c = $v.Retrieve('${CRED.resource}', '${CRED.user}'); $c.RetrievePassword(); $c.Password`);
  } catch { return ''; }
}
function saveToken(token) {
  // 合言葉はコマンドの文字に入れず、環境変数で渡す（プロセスの一覧に出さない）
  ps(`${VAULT} $v.Add((New-Object Windows.Security.Credentials.PasswordCredential('${CRED.resource}', '${CRED.user}', $env:AGY_NEW_TOKEN)))`,
    { AGY_NEW_TOKEN: token });
}

async function loadJudge() {
  const p = process.env.AGY_JUDGE || path.join(ROOT, 'scripts', 'agy-review', 'judge.mjs');
  if (!fs.existsSync(p)) {
    throw new Error(`判定役が見つかりません: ${p}\n（公開リポジトリには入れていない。toi-site の作業フォルダの scripts/agy-review/ を写すか、AGY_JUDGE で場所を指す）`);
  }
  return (await import(pathToFileURL(p).href)).judge;
}

function arg(name, def) {
  const i = process.argv.indexOf(name);
  return i < 0 ? def : (process.argv[i + 1] ?? def);
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--register')) {
    if (loadToken()) {
      console.log('この PC にはもう合言葉があります。DB に登録する1行は、いまの合言葉から出します（作り直すときは資格情報の nandepost-agy-review を消してから）。');
    } else {
      saveToken(randomBytes(32).toString('hex'));
    }
    const t = loadToken();
    if (!/^[0-9a-f]{64}$/.test(t)) throw new Error('資格情報に合言葉を入れられませんでした');
    const sha = createHash('sha256').update(t).digest('hex');
    console.log(`Supabase の SQL Editor で、この1行を流してください（合言葉そのものは入っていません）:\n\n  select toi_agy_register('${sha}', '${process.env.COMPUTERNAME ?? 'PC'}');\n`);
    return;
  }
  if (!argv.includes('--once') && !argv.includes('--loop')) {
    console.log('使い方: node scripts/agy-worker.mjs --register | --once | --loop <秒>  [--api <URL>] [--limit <件数>] [--notice（この PC に Windows の通知を出す）]');
    return;
  }
  const cfg = readConfig();
  const api = arg('--api', cfg.api);
  const token = loadToken();
  if (!/^[0-9a-f]{64}$/.test(token)) throw new Error('合言葉がありません。先に --register');
  const rpc = makeRpc(api, cfg.key);
  const judge = await loadJudge();
  const limit = Number(arg('--limit', 10));
  const every = Number(arg('--loop', 0));
  for (;;) {
    const at = new Date().toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' });
    let run = { ok: false, taken: 0, decided: 0, retry: 0 };
    try {
      const s = await runOnce({ rpc, judge, token, limit, log: console.log });
      run = { ok: true, ...s };
      console.log(`${at} 動かし方=${s.mode} 取った=${s.taken} 書き戻した=${s.decided} 載せた=${s.published} もう一度=${s.retry} ${JSON.stringify(s.verdicts)}`);
    } catch (e) {
      console.error(`${at} 止まった: ${e.message}`);   // 次の回にまた試す（乙なので、遅れるだけ）
    }
    // この PC に知らせる（2026-12-02 本人「このPCで作業できればいい」）: 運営が読むものが増えた・判定が続けて落ちている
    if (argv.includes('--notice')) {
      try {
        const { pcNotice } = await import('./staff-pc.mjs');
        const n = await pcNotice({ rpc, run });
        for (const t of n.toasts) console.log(`  知らせた: ${t.title}`);
      } catch (e) { console.error(`  知らせを出せなかった: ${e.message}`); }
    }
    if (!every) break;
    await new Promise((r) => setTimeout(r, every * 1000));
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
