// ただ見る欄の並べ方（12-04 作。12-05 本人「問いがループしているのと、回答がまだない問いは優先順位は下げたいね」で直した）。
//
// - この訪問でもう見た問いは並べない（「もう少し見る」で同じ問いをまた詰めない）。足りなければ7枚より短くする
// - 返事のある問い → 古典の言葉だけの問い → まだ何も無い問い。何も無い問いは、ほかを見終わってから
// - 同じ段では、この端末でまだ読み切っていない問いを先に（前の訪問で読んだ問いが毎回先頭に来ないように）
// - そのうえで、となりと気持ちか分野が違う問い・ちがう人の返事・長さが交互、を選ぶ（12-04 のまま）

export const W_N = 7;

const liveReplies = (q) => (q.replies || []).filter((r) => r.status === 'live');
const fromOf = (q) => { const r = liveReplies(q)[0]; return r ? r.from : ''; };

/** 段: 2＝人の返事がある／1＝古典の言葉だけ／0＝まだ何も無い */
export function tier(q, hasAi = () => false) {
  return liveReplies(q).length ? 2 : hasAi(q) ? 1 : 0;
}

// 段と「まだ読んでいない」の重みは、となりとの違い（最大 +6・−3）でひっくり返らない差にしてある
const BASE = [0, 20, 30], UNREAD = 15;

/**
 * pool: いま読める問い。first: 先頭に置く問いの id（見ていても置く）。
 * skip: この訪問でもう見た id。read: この端末で前に読み切った id。hasAi(q): 古典の言葉があるか。
 * 返すのは id の並び（最大 n）。見ていない問いが無ければ空（first を除く）
 */
export function watchOrder(pool, { first = '', skip = [], read = [], hasAi = () => false, rand = Math.random, n = W_N } = {}) {
  const sk = new Set(skip), rd = new Set(read);
  const f = first ? pool.find((q) => q.id === first) : null;
  const sh = pool.filter((q) => q !== f && !sk.has(q.id));
  for (let i = sh.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [sh[i], sh[j]] = [sh[j], sh[i]]; }
  const out = f ? [f] : [], used = new Set(out.map((q) => q.id));
  while (out.length < n) {
    const prev = out[out.length - 1], cand = sh.filter((q) => !used.has(q.id)); if (!cand.length) break;
    const sc = (q) => BASE[tier(q, hasAi)] + (rd.has(q.id) ? 0 : UNREAD)
      + (!prev || q.feel !== prev.feel || q.theme !== prev.theme ? 4 : 0)
      + (prev && q.feel !== prev.feel && q.theme !== prev.theme ? 1 : 0)
      + (prev && fromOf(q) && fromOf(q) === fromOf(prev) ? -3 : 0)
      + (prev && (q.text.length > 24) !== (prev.text.length > 24) ? 1 : 0);
    const best = cand.map((q, i) => [sc(q), i, q]).sort((a, b) => b[0] - a[0] || a[1] - b[1])[0][2];
    out.push(best); used.add(best.id);
  }
  return out.map((q) => q.id);
}
