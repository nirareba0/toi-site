#!/usr/bin/env node
// 施策を始める・止める（運営の印が要る＝scripts/staff-pc.mjs --register のあと）。群は web/js/experiments.mjs の DEFS から取る。
//
//   node scripts/experiment.mjs                       施策の一覧（定義と、サーバーでの状態）
//   node scripts/experiment.mjs --start rr1 [--ends 2027-01-09]   始める（端末が群に振り分けはじめる）
//   node scripts/experiment.mjs --stop rr1            止める（数は消えない。端末は群なしに戻る）
//
// 始める前に、AIOS の施策台帳（toi-corner/specs/experiments.md）に仮説と続ける／やめるの線を書く。始めてから線を動かさない。
// 本番の画面の見え方が変わる1押しなので、始めるのは本人の OK のあと。
import { pathToFileURL } from 'node:url';
import { loadToken, makeRpc, readConfig } from './staff-pc.mjs';
import { DEFS } from '../web/js/experiments.mjs';

export async function run({ rpc, token, argv }) {
  const arg = (n) => { const i = argv.indexOf(n); return i < 0 ? undefined : argv[i + 1]; };
  const id = arg('--start') || arg('--stop');
  if (!id) {
    const data = await rpc('staff_counts', { p_token: token, p_days: 1 }), on = new Map((data.experiments || []).map((e) => [e.id, e]));
    return Object.entries(DEFS).map(([k, d]) => { const e = on.get(k);
      return `${k}（群: ${d.arms.join('／')}）${e ? `${e.active ? '動いている' : '止めた'}・${e.started || '—'} から${e.ends ? ` ${e.ends} まで` : ''}` : 'まだ始めていない'}\n  ${d.about}`; }).join('\n');
  }
  const def = DEFS[id]; if (!def) throw new Error(`施策 ${id} は web/js/experiments.mjs の DEFS に無い`);
  const ends = arg('--ends'); if (ends && !/^\d{4}-\d{2}-\d{2}$/.test(ends)) throw new Error('--ends は YYYY-MM-DD');
  const r = await rpc('staff_experiment', { p_token: token, p_id: id, p_arms: def.arms, p_active: !!arg('--start'), p_ends: ends || null });
  return `${r.id}: ${r.active ? '始めた' : '止めた'}（群 ${r.arms.join('／')}・${r.started || '—'} から${r.ends ? ` ${r.ends} まで` : ''}）`;
}

async function main() {
  const argv = process.argv.slice(2), cfg = readConfig(), i = argv.indexOf('--api'), rpc = makeRpc(i < 0 ? cfg.api : argv[i + 1], cfg.key);
  const token = process.env.TOI_STAFF_TOKEN || loadToken();
  if (!token) { console.log('この PC はまだ運営として登録されていません。node scripts/staff-pc.mjs --register'); return; }
  console.log(await run({ rpc, token, argv }));
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main().catch((e) => { console.error(String(e.message || e)); process.exit(1); });
