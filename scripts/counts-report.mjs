#!/usr/bin/env node
// 個人を見分けない数（supabase/next-counts.sql）を、この PC で読む。運営の印（scripts/staff-pc.mjs --register で入れたもの）が要る。
//
//   node scripts/counts-report.mjs              直近28日
//   node scripts/counts-report.mjs --days 7     直近7日
//   node scripts/counts-report.mjs --plan <施策台帳.md>   施策の群を比べ、台帳の線と照らす（台帳は AIOS の toi-corner/specs/experiments.md）
//   node scripts/counts-report.mjs --api http://127.0.0.1:8796   手元（next-dev）を読む
//
// 出すもの: 出来事ごとの数、入口（?src=）ごとの「開いた」、好奇心の指標（分母が 20 未満なら割り算をしない）、施策の群ごとの数と判定。
// 指標の意味は AIOS の core/projects/toi-corner/specs/curiosity-metrics-20261204.md §5。
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { loadToken, makeRpc, readConfig } from './staff-pc.mjs';
import { EVENTS, indicators, totals, outside, MIN_DENOM } from '../web/js/counts.mjs';
import { readPlans, judge } from '../web/js/experiments.mjs';

const LABEL = { open: '開いた', q_open: '人の問いを開いた', view: '返事・古典の言葉が出た', more: '応えと出どころを開いた', q2: '2つ目の問いへ', q3: '3つ目の問いへ',
  cross: '違う分野の問いへ', next_tap: '「次の問い」を押した', note_after: '読んだあとノートに残した', ask_after: '読んだあと自分の問いを出した',
  think: '考えはじめた', ask: '問いを出した', reply: '返事を出した', stop: '「きょうはここまで」', back7: '7日以内にまた開いた',
  notify: '「知らせを受け取る」を開いた', standalone: 'ホーム画面のアイコンから開いた', push_ok: '通知を許可した', read_end: '1問を返事まで読み切った', read3: '3問を返事まで読み切った' };

const pct = (x) => (x == null ? '—' : `${Math.round(x * 1000) / 10}%`);

/** 施策ごとの節。plans は台帳から読んだもの（無ければ群ごとの数だけ） */
export function formatExperiments(data, plans = []) {
  const rows = data.rows || [], exps = data.experiments || [], out = [];
  for (const e of exps) {
    const plan = plans.find((p) => p.id === e.id);
    out.push('', `施策 ${e.id}（${e.active ? '動いている' : '止めた'}・${e.started || '—'} から${e.ends ? ` ${e.ends} まで` : ''}）`);
    for (const arm of e.arms) {
      const t = totals(rows, (r) => r.arm === `${e.id}:${arm}`);
      out.push(`  群 ${arm}: 開いた ${t.open || 0}・問いを開いた ${t.q_open || 0}・読み切った ${t.read_end || 0}・3問読み切った ${t.read3 || 0}・2つ目へ ${t.q2 || 0}・3つ目へ ${t.q3 || 0}・区切って終えた ${t.stop || 0}・7日以内にまた ${t.back7 || 0}`);
    }
    if (!plan) { out.push('  （台帳にこの施策の線が無い。--plan で台帳を渡すと判定する）'); continue; }
    const j = judge(rows, plan);
    out.push(`  主な数「${plan.primary.label}」: ${j.arms.map((a) => `${a.arm} ${pct(a.rate)}（${a.num}／${a.den}）`).join('・')}`);
    for (const g of j.guards) out.push(`  守る数「${g.label}」: ${plan.control} ${pct(g.control)}・${plan.treatment} ${pct(g.treatment)}（下がってよいのは ${g.maxDrop} ポイントまで）`);
    out.push(`  判定: ${j.verdict} — ${j.why}`);
  }
  return out;
}

export function formatReport(data, plans = []) {
  const rows = data.rows || [], out = [];
  out.push(`個人を見分けない数（${data.from} 〜 ${data.to}）`);
  if (!rows.length && !(data.experiments || []).length) { out.push('まだ1件もありません。'); return out.join('\n'); }
  const t = totals(rows);
  out.push('', '出来事（全体／問いを出す側／応える側）');
  for (const e of EVENTS) { if (!t[e]) continue;
    const teen = totals(rows, (r) => outside(r) && r.side === 'teen')[e] || 0, adult = totals(rows, (r) => outside(r) && r.side === 'adult')[e] || 0;
    out.push(`  ${String(t[e]).padStart(5)}  ${LABEL[e] || e}（${teen}／${adult}）`); }
  const bySrc = {}; for (const r of rows) if (r.event === 'open' && outside(r)) bySrc[r.src || '（入口の印なし）'] = (bySrc[r.src || '（入口の印なし）'] || 0) + Number(r.n);
  out.push('', '入口ごとの「開いた」');
  for (const [k, v] of Object.entries(bySrc).sort((a, b) => b[1] - a[1])) out.push(`  ${String(v).padStart(5)}  ${k}`);
  out.push('', `好奇心の指標（分母が ${MIN_DENOM} 未満なら、割り算をしない）`);
  for (const i of indicators(rows)) out.push(`  ${i.label}: ${i.rate == null ? `${i.num} ／ ${i.den}（まだ少ない）` : `${Math.round(i.rate * 100)}%（${i.num} ／ ${i.den}）`}`);
  out.push(...formatExperiments(data, plans));
  return out.join('\n');
}

async function main() {
  const argv = process.argv.slice(2), arg = (n) => { const i = argv.indexOf(n); return i < 0 ? undefined : argv[i + 1]; };
  const cfg = readConfig(), rpc = makeRpc(arg('--api') ?? cfg.api, cfg.key);
  const token = process.env.TOI_STAFF_TOKEN || loadToken();
  if (!token) { console.log('この PC はまだ運営として登録されていません。node scripts/staff-pc.mjs --register'); return; }
  const plans = arg('--plan') ? readPlans(fs.readFileSync(arg('--plan'), 'utf8')) : [];
  console.log(formatReport(await rpc('staff_counts', { p_token: token, p_days: Number(arg('--days') ?? 28) }), plans));
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main().catch((e) => { console.error(String(e.message || e)); process.exit(1); });
