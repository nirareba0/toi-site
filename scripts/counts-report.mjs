#!/usr/bin/env node
// 個人を見分けない数（supabase/next-counts.sql）を、この PC で読む。運営の印（scripts/staff-pc.mjs --register で入れたもの）が要る。
//
//   node scripts/counts-report.mjs              直近28日
//   node scripts/counts-report.mjs --days 7     直近7日
//   node scripts/counts-report.mjs --api http://127.0.0.1:8796   手元（next-dev）を読む
//
// 出すもの: 出来事ごとの数、入口（?src=）ごとの「開いた」、好奇心の指標（分母が 20 未満なら割り算をしない）。
// 指標の意味は AIOS の core/projects/toi-corner/specs/curiosity-metrics-20261204.md §5。
import { pathToFileURL } from 'node:url';
import { loadToken, makeRpc, readConfig } from './staff-pc.mjs';
import { EVENTS, indicators, totals, MIN_DENOM } from '../web/js/counts.mjs';

const LABEL = { open: '開いた', q_open: '人の問いを開いた', view: '返事・古典の言葉が出た', more: '応えと出どころを開いた', q2: '2つ目の問いへ', q3: '3つ目の問いへ',
  cross: '違う分野の問いへ', next_tap: '「次の問い」を押した', note_after: '読んだあとノートに残した', ask_after: '読んだあと自分の問いを出した',
  think: '考えはじめた', ask: '問いを出した', reply: '返事を出した', stop: '「きょうはここまで」', back7: '7日以内にまた開いた',
  notify: '「知らせを受け取る」を開いた', standalone: 'ホーム画面のアイコンから開いた', push_ok: '通知を許可した' };

export function formatReport(data) {
  const rows = data.rows || [], out = [];
  out.push(`個人を見分けない数（${data.from} 〜 ${data.to}）`);
  if (!rows.length) { out.push('まだ1件もありません。'); return out.join('\n'); }
  const t = totals(rows);
  out.push('', '出来事（全体／問いを出す側／応える側）');
  for (const e of EVENTS) { if (!t[e]) continue;
    const teen = totals(rows, (r) => r.side === 'teen')[e] || 0, adult = totals(rows, (r) => r.side === 'adult')[e] || 0;
    out.push(`  ${String(t[e]).padStart(5)}  ${LABEL[e] || e}（${teen}／${adult}）`); }
  const bySrc = {}; for (const r of rows) if (r.event === 'open') bySrc[r.src || '（入口の印なし）'] = (bySrc[r.src || '（入口の印なし）'] || 0) + Number(r.n);
  out.push('', '入口ごとの「開いた」');
  for (const [k, v] of Object.entries(bySrc).sort((a, b) => b[1] - a[1])) out.push(`  ${String(v).padStart(5)}  ${k}`);
  out.push('', `好奇心の指標（分母が ${MIN_DENOM} 未満なら、割り算をしない）`);
  for (const i of indicators(rows)) out.push(`  ${i.label}: ${i.rate == null ? `${i.num} ／ ${i.den}（まだ少ない）` : `${Math.round(i.rate * 100)}%（${i.num} ／ ${i.den}）`}`);
  out.push(`  また来た（7日以内）: ${t.back7 || 0}`);
  return out.join('\n');
}

async function main() {
  const argv = process.argv.slice(2), arg = (n) => { const i = argv.indexOf(n); return i < 0 ? undefined : argv[i + 1]; };
  const cfg = readConfig(), rpc = makeRpc(arg('--api') ?? cfg.api, cfg.key);
  const token = process.env.TOI_STAFF_TOKEN || loadToken();
  if (!token) { console.log('この PC はまだ運営として登録されていません。node scripts/staff-pc.mjs --register'); return; }
  console.log(formatReport(await rpc('staff_counts', { p_token: token, p_days: Number(arg('--days') ?? 28) })));
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main().catch((e) => { console.error(String(e.message || e)); process.exit(1); });
