#!/usr/bin/env node
// 運営の承認を、この PC でさばく（2026-12-02 本人「運営の端末はべつにいらないかな、このPCで作業できればいい」）。
// スマホの #staff と同じ関数（staff_status・staff_queue・staff_agy_marks・staff_decide）を呼ぶだけ。DB は何も変えていない。
//
//   node scripts/staff-pc.mjs --register          この PC を運営として登録する（印を Windows の資格情報に入れ、SQL Editor に流す1行を出す）
//   node scripts/staff-pc.mjs                     運営が読むもの（Agy が止めた・決まりで保留・6時間だれも読んでいない）を並べる
//   node scripts/staff-pc.mjs --all               載っていないもの全部（Agy がこれから読むものも）
//   node scripts/staff-pc.mjs --decide <id の頭> approve|reject|restore|hold   1件を決める（載せる／載せない／載せないを戻す／そのまま）
//   node scripts/staff-pc.mjs --count             数だけ
//
// 守ること:
// - 載せる・載せないを決めるのは人。このスクリプトは本人が1件ずつ言ったときだけ --decide を打つ（AI が自分で決めて打たない）
// - 印（64 桁の 16 進）は Windows の資格情報（または環境変数 TOI_STAFF_TOKEN）にだけ置く。画面・Git・Drive に出さない。DB はハッシュだけ持つ
// - 知らせ（Windows の通知）に本文・名前は載せない。数と種類だけ
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CRED = { resource: 'nandepost-staff', user: 'pc' };
export const UNREAD_HOURS = 6;   // proto-base.sql の toi_review_pending と同じ（6時間だれも読んでいない＝見回りが止まっている）
export const ACTIONS = ['approve', 'reject', 'restore', 'hold'];

const FLAG_WORDS = { sos: '相談先が要る言葉', contact: '連絡先らしきもの', school: '学校名らしきもの', address: '住所らしきもの', name: '人名らしきもの', burst: '連投' };
const REASON_WORDS = { personal: '個人の情報', attack: '人を傷つける', sexual: '性的', contact: '連絡先', ad: '宣伝', harm: '危ない話', other: 'その他', none: '' };

/** この1件は人が読むものか（toi_review_pending と同じ決まり。live でなければ載っていないもの全部） */
export function needsPerson(item, mark, mode, now = Date.now()) {
  if (mode !== 'live') return true;
  if (mark && (mark.state === 'rule' || mark.state === 'done')) return true;
  return (!mark || mark.state === 'taken') && now - Date.parse(item.created_at) > UNREAD_HOURS * 3600e3;
}

/** Agy の読みを短い言葉に */
export function markWords(mark, mode) {
  if (mode !== 'live') return `Agy は ${mode}（載せるのは人）`;
  if (!mark || mark.state === 'taken') return 'Agy がまだ読めていない（6時間以上）';
  if (mark.state === 'rule') return '決まりで保留';
  if (mark.verdict === 'hide') return `Agy が下げた（${REASON_WORDS[mark.reason] || mark.reason || '理由なし'}）`;
  if (mark.verdict === 'unsure') return 'Agy が「分からない」';
  if (mark.verdict === 'pass') return 'Agy は通したが載らなかった';
  return `Agy: ${mark.state}`;
}

/** 一覧を読む。rpc(関数名, 引数) は Supabase の rpc を呼ぶ関数 */
export async function readQueue({ rpc, token, all = false, now = Date.now() }) {
  const st = await rpc('staff_status', { p_token: token, p_client_hash: null });
  if (!st?.staff) return { staff: false, waiting: !!st?.waiting };
  const q = await rpc('staff_queue', { p_token: token });
  const m = await rpc('staff_agy_marks', { p_token: token });
  const mode = m?.mode ?? 'shadow';
  const marks = new Map((m?.marks ?? []).map((x) => [`${x.kind}:${x.id}`, x]));
  const items = (q?.items ?? []).map((it) => {
    const mark = marks.get(`${it.kind}:${it.id}`) ?? null;
    return { ...it, mark, person: needsPerson(it, mark, mode, now) };
  });
  const shown = all ? items : items.filter((it) => it.person);
  return { staff: true, mode, pending: st.pending ?? q?.pending ?? 0, total: items.length, items: shown };
}

/** id の頭（8けたなど）から1件を選ぶ。無い・2件以上はエラー */
export function resolveId(items, prefix) {
  const p = String(prefix ?? '').trim().toLowerCase();
  if (p.length < 4) throw new Error('id の頭を4けた以上で指してください');
  const hit = items.filter((it) => String(it.id).toLowerCase().startsWith(p));
  if (hit.length === 0) throw new Error(`「${p}」で始まるものは、載っていないものの中にありません`);
  if (hit.length > 1) throw new Error(`「${p}」で始まるものが ${hit.length} 件あります。もう少し長く`);
  return hit[0];
}

/** 1件を決める。載っていないもの全部（--all と同じ）から選ぶので、Agy がこれから読むものも人が先に決められる */
export async function decide({ rpc, token, prefix, action, now = Date.now() }) {
  if (!ACTIONS.includes(action)) throw new Error(`決め方は ${ACTIONS.join(' / ')} のどれか`);
  const view = await readQueue({ rpc, token, all: true, now });
  if (!view.staff) throw new Error('この PC はまだ運営として登録されていません（--register）');
  const it = resolveId(view.items, prefix);
  const r = await rpc('staff_decide', { p_token: token, p_kind: it.kind, p_id: it.id, p_action: action });
  return { item: it, changed: !!r?.changed, pending: r?.pending };
}

const KIND_WORDS = { question: '問い', answer: '返事' };
const jst = (t) => new Date(t).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** 一覧を文字にする（本文はこの画面にだけ出す。ファイルに残さない） */
export function formatQueue(view) {
  if (!view.staff) {
    return view.waiting
      ? 'この PC は登録を待っています。--register で出た1行を SQL Editor で流してください（10分で切れたら --register をもう一度）'
      : 'この PC はまだ運営として登録されていません。node scripts/staff-pc.mjs --register';
  }
  const head = `Agy: ${view.mode}／運営が読むもの ${view.pending} 件（載っていないもの全部で ${view.total} 件）`;
  if (!view.items.length) return `${head}\nいま読むものはありません。`;
  const lines = [head, ''];
  for (const it of view.items) {
    const flags = (it.flags ?? []).map((f) => FLAG_WORDS[f] || f);
    const who = it.kind === 'answer' ? `・${it.role_label ?? ''}${it.via ? `（${it.via}）` : ''}` : (it.nickname ? `・${it.nickname}` : '');
    lines.push(`■ ${String(it.id).slice(0, 8)} ${KIND_WORDS[it.kind] ?? it.kind}${who}・${jst(it.created_at)}`);
    lines.push(`  ${markWords(it.mark, view.mode)}${flags.length ? `／決まり: ${flags.join('・')}` : ''}`);
    if (it.kind === 'answer') lines.push(`  問い${it.question_approved ? '' : '（まだ載っていない）'}: ${it.question_body ?? ''}`);
    lines.push(`  本文: ${it.body}`);
    lines.push('');
  }
  lines.push('決める: node scripts/staff-pc.mjs --decide <id の頭> approve（載せる）| reject（載せない）| hold（そのまま）');
  return lines.join('\n');
}

// ---------------------------------------------------------------- 知らせ（見回り役の1回ごとに呼ぶ）

export const FAIL_RUNS = 3;            // 判定が続けて落ちたら（10分おきなら30分）知らせる
export const REMIND_HOURS = 12;        // 読むものが残っているとき、同じ数でも12時間たったらもう一度
export const FAIL_REMIND_HOURS = 6;    // 判定が落ち続けているときの知らせ直し

/**
 * 前の状態と今回の見回りの結果から、知らせを出すかを決める（純粋な関数）。
 * run: { ok: 見回りが最後まで動いたか, taken, decided, retry }  pending: 運営が読む数（登録していなければ null）
 * 返す: { state: 次に保存する状態, toasts: [{ title, body }] }
 */
export function planNotice(prev = {}, { run, pending }, now = Date.now()) {
  const state = { ...prev, at: new Date(now).toISOString() };
  const toasts = [];
  const broken = !run?.ok || (run.retry > 0 && run.decided === 0);
  state.failRuns = broken ? (prev.failRuns ?? 0) + 1 : 0;
  if (broken && state.failRuns >= FAIL_RUNS) {
    const last = prev.failToastAt ? Date.parse(prev.failToastAt) : 0;
    if (state.failRuns === FAIL_RUNS || now - last > FAIL_REMIND_HOURS * 3600e3) {
      toasts.push({ title: 'なんでポスト: 見回りが判定できていません',
        body: `${state.failRuns} 回続けて落ちています（worker.log）。Agy のモデル名・ログインを確かめてください` });
      state.failToastAt = new Date(now).toISOString();
    }
  }
  if (!broken) state.failToastAt = null;
  if (typeof pending === 'number') {
    const before = prev.pending ?? 0;
    const last = prev.pendingToastAt ? Date.parse(prev.pendingToastAt) : 0;
    if (pending > 0 && (pending > before || now - last > REMIND_HOURS * 3600e3)) {
      toasts.push({ title: `なんでポスト: 運営が読むものが ${pending} 件`, body: 'Claude に「なんでポストの承認待ちを見せて」' });
      state.pendingToastAt = new Date(now).toISOString();
    }
    state.pending = pending;
  }
  return { state, toasts };
}

const NOTICE_DIR = path.join(process.env.LOCALAPPDATA ?? path.join(process.env.HOME ?? '.', 'AppData', 'Local'), 'AIOS', 'agy-worker');
const NOTICE_FILE = path.join(NOTICE_DIR, 'pc-notice.json');

/** 見回り役から呼ぶ。失敗しても見回りは止めない（知らせは添えもの） */
export async function pcNotice({ rpc, run, file = NOTICE_FILE, show = showToast, now = Date.now() }) {
  let prev = {};
  try { prev = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* はじめて */ }
  let pending = null;
  const token = loadToken();
  if (token) {
    try {
      const st = await rpc('staff_status', { p_token: token, p_client_hash: null });
      if (st?.staff) pending = st.pending ?? 0;
    } catch { /* 数が取れなければ、数の知らせだけ飛ばす */ }
  }
  const { state, toasts } = planNotice(prev, { run, pending }, now);
  for (const t of toasts) { try { show(t); } catch { /* 通知が出せない環境 */ } }
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(state, null, 1)); } catch { /* 書けなくても続ける */ }
  return { state, toasts };
}

// ---------------------------------------------------------------- Windows（資格情報・通知）

// Windows PowerShell 5.1 を使う（pwsh 7 では WinRT の型を読めない）
function ps(script, env = {}) {
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { encoding: 'utf8', env: { ...process.env, ...env }, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}
const VAULT = "[void][Windows.Security.Credentials.PasswordVault,Windows.Security.Credentials,ContentType=WindowsRuntime]; $v = New-Object Windows.Security.Credentials.PasswordVault;";
export function loadToken() {
  if (process.env.TOI_STAFF_TOKEN) return process.env.TOI_STAFF_TOKEN;
  if (process.platform !== 'win32') return '';
  try {
    const t = ps(`${VAULT} $c = $v.Retrieve('${CRED.resource}', '${CRED.user}'); $c.RetrievePassword(); $c.Password`);
    return /^[0-9a-f]{64}$/.test(t) ? t : '';
  } catch { return ''; }
}
function saveToken(token) {
  // 印はコマンドの文字に入れず、環境変数で渡す（プロセスの一覧に出さない）
  ps(`${VAULT} $v.Add((New-Object Windows.Security.Credentials.PasswordCredential('${CRED.resource}', '${CRED.user}', $env:TOI_NEW_TOKEN)))`,
    { TOI_NEW_TOKEN: token });
}

const xml = (s) => String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]);
/** Windows の通知を1つ出す。文字は環境変数で渡す（コマンドに混ぜない） */
export function showToast({ title, body }) {
  if (process.platform !== 'win32') return;
  ps([
    '[void][Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime];',
    '[void][Windows.Data.Xml.Dom.XmlDocument,Windows.Data.Xml.Dom,ContentType=WindowsRuntime];',
    '$x = New-Object Windows.Data.Xml.Dom.XmlDocument;',
    "$x.LoadXml(\"<toast><visual><binding template='ToastGeneric'><text>$env:TOI_T1</text><text>$env:TOI_T2</text></binding></visual></toast>\");",
    "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show([Windows.UI.Notifications.ToastNotification]::new($x))",
  ].join(' '), { TOI_T1: xml(title), TOI_T2: xml(body) });
}

// ---------------------------------------------------------------- つなぎ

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
export function readConfig() {
  const src = fs.readFileSync(path.join(ROOT, 'web', 'js', 'config.js'), 'utf8');
  const get = (k) => (src.match(new RegExp(`${k}\\s*=\\s*"([^"]+)"`)) ?? [])[1];
  return { api: get('SUPABASE_URL'), key: get('SUPABASE_ANON_KEY') };
}

function arg(name) {
  const i = process.argv.indexOf(name);
  return i < 0 ? undefined : process.argv[i + 1];
}

async function main() {
  const argv = process.argv.slice(2);
  const cfg = readConfig();
  const rpc = makeRpc(arg('--api') ?? cfg.api, cfg.key);

  if (argv.includes('--register')) {
    let token = loadToken();
    if (!token) { saveToken(randomBytes(32).toString('hex')); token = loadToken(); }
    if (!token) throw new Error('資格情報に印を入れられませんでした');
    const r = await rpc('staff_pair_start', { p_token: token, p_client_hash: null });
    if (r?.staff) { console.log('この PC はもう運営として登録されています。'); return; }
    if (!r?.ok) throw new Error(`登録コードを作れませんでした（${r?.reason ?? '?'}）`);
    console.log(`Supabase の SQL Editor で、この1行を流してください（10分有効。印そのものは入っていません）:\n\n  select toi_staff_pair('${r.code}', '${process.env.COMPUTERNAME ?? 'PC'}');\n\n流したら node scripts/staff-pc.mjs で一覧が出ます。`);
    return;
  }

  const token = loadToken();
  if (!token) { console.log('この PC はまだ運営として登録されていません。node scripts/staff-pc.mjs --register'); return; }

  if (argv.includes('--decide')) {
    const i = argv.indexOf('--decide');
    const [prefix, action] = [argv[i + 1], argv[i + 2]];
    const r = await decide({ rpc, token, prefix, action });
    const word = { approve: '載せた', reject: '載せないにした', restore: '載せないを戻した', hold: 'そのままにした' }[action];
    console.log(`${String(r.item.id).slice(0, 8)}（${KIND_WORDS[r.item.kind]}）を${r.changed || action === 'hold' ? word : `${word}つもりが、変わらなかった（もう決まっていた？）`}。運営が読むもの 残り ${r.pending ?? '?'} 件`);
    return;
  }
  const view = await readQueue({ rpc, token, all: argv.includes('--all') });
  if (argv.includes('--count')) { console.log(view.staff ? `運営が読むもの ${view.pending} 件（Agy: ${view.mode}）` : '未登録'); return; }
  console.log(formatQueue(view));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
