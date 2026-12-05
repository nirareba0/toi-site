// 施策（2026-12-05 本人「こういう施策とその結果を取得して方向性もきめていきたい」）の、端末の側と読む側。
//
// 流れ: 施策をここ（DEFS）に足す → 運営の PC で `node scripts/experiment.mjs --start <id>` → 端末は、動いている施策だけ群に振り分ける
//   → 数える部品（counts.mjs）が、同じ +1 を群の名前つきでもう1つ送る → `node scripts/counts-report.mjs --plan <台帳>` で群を比べ、線と照らす。
// 仮説・続ける／やめるの線・結果は AIOS の施策台帳（core/projects/toi-corner/specs/experiments.md）に、始める前に書く。
//
// 守ること:
//   - 振り分けは端末の中だけ（localStorage の toi.exp）。サーバーへは群の名前だけが届く（だれがどの群かは届かない）
//   - 施策の群に入っても、群の外の数（全体の数）は変わらない
//   - 使う人に、施策や群があることを見せない。群の中身は、本番に出してよいものだけにする

/** 施策の定義。id は英小文字と数字12字まで。群は2〜4つで、最初が「いまのまま」 */
export const DEFS = {
  rr1: {
    arms: ['off', 'show'],
    about: '自分の読了率（いま読める問いのうち、返事まで読み切った問いの割合）を、見る欄の入口の札と区切りの1枚に出す',
  },
};

const KEY = 'toi.exp';
const get = (st, k) => { try { return st.getItem(k); } catch (e) { return null; } };
const set = (st, k, v) => { try { st.setItem(k, v); } catch (e) { /* 保存できない端末でも、画面は止めない */ } };
const sameArms = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * 動いている施策（サーバーの next_experiments_on の答え）に、この端末を振り分ける。
 * 前に振り分けた群は保つ。止まった施策・定義と群が違う施策は外す。force は '?exp=rr1:show' の値（見本を見るとき）
 * 返すのは { 施策: 群 }
 */
export function assign(local, active, { rand = Math.random, force = '' } = {}) {
  let saved; try { saved = JSON.parse(get(local, KEY)) || {}; } catch (e) { saved = {}; }
  const out = {};
  for (const e of Array.isArray(active) ? active : []) {
    const def = DEFS[e && e.id]; if (!def || !sameArms(def.arms, e.arms)) continue;
    out[e.id] = def.arms.includes(saved[e.id]) ? saved[e.id] : def.arms[Math.min(def.arms.length - 1, Math.floor(rand() * def.arms.length))];
  }
  const m = /^([a-z0-9]{1,12}):([a-z0-9]{1,12})$/.exec(force || '');
  if (m && DEFS[m[1]] && DEFS[m[1]].arms.includes(m[2])) out[m[1]] = m[2];
  set(local, KEY, JSON.stringify(out));
  return out;
}
/** 数える部品に渡す群の名前（['rr1:show']） */
export const armTags = (map) => Object.entries(map || {}).map(([id, arm]) => id + ':' + arm);

// ---- 読む側（運営）: 群ごとの数を、台帳の線と照らす ----

/** 台帳（Markdown）から、```json の塊のうち id のあるものを読む */
export function readPlans(md) {
  const out = [];
  for (const m of String(md).matchAll(/```json\s*\n([\s\S]*?)```/g)) { try { const o = JSON.parse(m[1]); if (o && o.id) out.push(o); } catch (e) { /* 読めない塊は飛ばす */ } }
  return out;
}

const sum = (t, names) => names.reduce((s, e) => s + (t[e] || 0), 0);
function armTotals(rows, id, arm) {
  const t = {}; for (const r of rows) if (r.arm === id + ':' + arm) t[r.event] = (t[r.event] || 0) + Number(r.n || 0); return t;
}
/** 2つの割合の差が偶然でないかの目安（z）。分母が 0 なら 0 */
export function zScore(x1, n1, x2, n2) {
  if (!n1 || !n2) return 0; const p = (x1 + x2) / (n1 + n2), se = Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n2));
  return se ? (x2 / n2 - x1 / n1) / se : 0;
}

/**
 * plan: { id, control, treatment, primary: {label, num:[...], den}, guards: [{label, num, den, maxDrop}], minDenom, adopt, drop }
 *   adopt: 主な数が何ポイント上がれば「続ける」か。drop: これ以下なら「やめる」（例 0 = 上がらなければやめる）
 *   guards: 下がってはいけない数。maxDrop ポイントより下がったら、主な数が上がっても「やめる」
 * 返すのは { arms: [{arm, den, num, rate}], diff, z, verdict, why }
 */
export function judge(rows, plan) {
  const c = armTotals(rows, plan.id, plan.control), t = armTotals(rows, plan.id, plan.treatment);
  const rate = (tt, m) => { const den = tt[m.den] || 0, num = sum(tt, m.num); return { num, den, rate: den ? num / den : null }; };
  const pc = rate(c, plan.primary), pt = rate(t, plan.primary), min = plan.minDenom ?? 100;
  const arms = [{ arm: plan.control, ...pc }, { arm: plan.treatment, ...pt }];
  const guards = (plan.guards || []).map((g) => { const gc = rate(c, g), gt = rate(t, g);
    return { label: g.label, control: gc.rate, treatment: gt.rate, drop: gc.rate != null && gt.rate != null ? (gc.rate - gt.rate) * 100 : null, maxDrop: g.maxDrop }; });
  if (pc.den < min || pt.den < min) return { arms, guards, diff: null, z: null, verdict: 'まだ少ない', why: `どちらの群も分母（${plan.primary.den}）が ${min} 以上になるまで判定しない` };
  const diff = (pt.rate - pc.rate) * 100, z = zScore(pc.num, pc.den, pt.num, pt.den);
  const broken = guards.find((g) => g.drop != null && g.drop > g.maxDrop);
  if (broken) return { arms, guards, diff, z, verdict: 'やめる', why: `「${broken.label}」が ${broken.drop.toFixed(1)} ポイント下がった（許すのは ${broken.maxDrop} まで）` };
  if (diff >= plan.adopt && z >= 1.64) return { arms, guards, diff, z, verdict: '続ける', why: `主な数が ${diff.toFixed(1)} ポイント上がり、偶然とは言いにくい（z=${z.toFixed(2)}）` };
  if (diff <= plan.drop) return { arms, guards, diff, z, verdict: 'やめる', why: `主な数が ${diff.toFixed(1)} ポイント（線は ${plan.drop} 以下でやめる）` };
  return { arms, guards, diff, z, verdict: 'はっきりしない', why: `差は ${diff.toFixed(1)} ポイント（z=${z.toFixed(2)}）。台帳の「はっきりしないとき」に従う` };
}
