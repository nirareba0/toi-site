// 読み切った問い（2026-12-05 本人「バッジをそろえるとかは興味ないけど読了率とかがでたら興味もってもらえるかも」）。
//
// 「読み切った」: 問いの1文と、返事（と古典の言葉）の終わりまでが、画面に出ていたこと（決めるのは index.html の armReads・watchRead）。
// どの問いを読み切ったかは、この端末の localStorage（toi.read）にだけ置く。サーバーへは送らない（数える部品へは「読み切った」の +1 だけ）。
// 見せるのは割合と数だけ。バッジ・集める印・連続の日数は作らない。

const KEY = 'toi.read', MAX = 3000;
const get = (st, k) => { try { return st.getItem(k); } catch (e) { return null; } };
const set = (st, k, v) => { try { st.setItem(k, v); } catch (e) { /* 保存できない端末でも、画面は止めない */ } };

export function readIds(local) {
  try { const a = JSON.parse(get(local, KEY)); return Array.isArray(a) ? a.filter((x) => typeof x === 'string') : []; } catch (e) { return []; }
}
/** 読み切った問いを1つ覚える。はじめて読み切ったときだけ true */
export function markRead(local, id) {
  if (!id || typeof id !== 'string') return false;
  const a = readIds(local); if (a.includes(id)) return false;
  a.push(id); set(local, KEY, JSON.stringify(a.slice(-MAX))); return true;
}
/** liveIds: いま読める問いの id。消えた問いは数えない */
export function readRate(local, liveIds) {
  const live = new Set(liveIds || []), read = readIds(local).filter((id) => live.has(id)).length, total = live.size;
  // 1問でも読んでいれば 1% 以上と出す（「1／107（0%）」と出さない）。ぜんぶ読むまで 100% と出さない
  return { read, total, pct: total && read ? Math.min(read < total ? 99 : 100, Math.max(1, Math.floor((read / total) * 100))) : 0 };
}
/** 画面の1行。0問のときは出さない（空文字） */
export function rateText(r, where = 'teaser') {
  if (!r || !r.total || !r.read) return '';
  if (r.read >= r.total) return `いま読める問いを、ぜんぶ読んだ（${r.total}問）`;
  return where === 'end' ? `ここまでで、いま読める問いの ${r.pct}% を読んだ（${r.read}／${r.total}）` : `読んだ問い ${r.read}／${r.total}（${r.pct}%）`;
}
