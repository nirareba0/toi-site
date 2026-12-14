export { landscape, skyColor } from "./watch-art.mjs";
// ただ見る欄の並べ方（12-04 作。12-05 本人「問いがループしているのと、回答がまだない問いは優先順位は下げたいね」で直した）。
//
// - この訪問でもう見た問いは並べない（「もう少し見る」で同じ問いをまた詰めない）。足りなければ7枚より短くする
// - 返事のある問い（mix では途中で古典も） → 古典の言葉だけの問い → まだ何も無い問い。何も無い問いは、ほかを見終わってから
// - 同じ段では、この端末でまだ読み切っていない問いを先に（前の訪問で読んだ問いが毎回先頭に来ないように）
// - そのうえで、となりと気持ちか分野が違う問い・ちがう人の返事・長さが交互、を選ぶ（12-04 のまま）

export const W_N = 7;

const liveReplies = (q) => (q.replies || []).filter((r) => r.status === 'live');
const fromOf = (q) => { const r = liveReplies(q)[0]; return r ? r.from : ''; };

/** 段: 2＝人の返事がある／1＝古典の言葉だけ／0＝まだ何も無い */
export function tier(q, hasAi = () => false) {
  return liveReplies(q).length ? 2 : hasAi(q) ? 1 : 0;
}

// 段と「まだ読んでいない」の重みは、となりとの違いでひっくり返らない差にしてある
const BASE = [0, 200, 300], UNREAD = 150;

// 本文の写しを作らず、挿絵・抜粋の位置だけを指定。対象が下がったら候補にも入らない。
const illustrated = new Map([
  ['1e6a0319', 'penguin'], ['1c6a15a6', 'travel'], ['389910de', 'time'], ['a8b94ffc', 'tea'],
]);
export const illustration = q => illustrated.get(q.id.slice(0, 8));

// 人の返事の中の連続した原文。途中から見せるときも、開けば全員の全文を元の順で読める。
export function samples(q) {
  const replies = liveReplies(q);
  const scene = illustration(q);
  const pair = scene === 'tea' && replies.length >= 3 ? [replies[0], replies[2]] : replies.slice(0, 2);
  return pair.map((r, i) => {
    const sentences = r.text.match(/[^。？！\n]+[。？！]*|[。？！]+/gu) || [];
    const start = scene === 'penguin' ? 2 : scene === 'travel' && !i ? 1 : 0;
    const excerpt = scene === 'penguin' ? sentences.slice(start, start + 2).join('')
      : scene === 'time' ? r.text.split('\n').slice(0, 2).join('\n') : sentences[start];
    const text = excerpt && r.text.includes(excerpt) ? excerpt : sentences[0] || r.text;
    return { from:r.from, text, whole:text === r.text };
  });
}

// 初回は分野をまたいで絵のある問いをつなぎ、別の切り口のある問いを次の入口にも残す。
function editorScore(q, position) {
  const art = illustration(q);
  if (!position) return ({ penguin:40, tea:36, travel:32, time:28 })[art] || 0;
  if (art === 'tea') return -10;
  return ({ travel:12, time:7, penguin:6 })[art] || 0;
}

/**
 * pool: いま読める問い。first: 先頭に置く問いの id（見ていても置く）。
 * skip: この訪問でもう見た id。read: この端末で前に読み切った id。hasAi(q): 古典の言葉があるか。
 * 返すのは id の並び（最大 n）。見ていない問いが無ければ空（first を除く）
 */
export function watchOrder(pool, { first = '', skip = [], read = [], hasAi = () => false, rand = Math.random, n = W_N, mix = false } = {}) {
  const sk = new Set(skip), rd = new Set(read);
  const f = first ? pool.find((q) => q.id === first) : null;
  const sh = pool.filter((q) => q !== f && !sk.has(q.id));
  for (let i = sh.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [sh[i], sh[j]] = [sh[j], sh[i]]; }
  const out = f ? [f] : [], used = new Set(out.map((q) => q.id));
  while (out.length < n) {
    const prev = out[out.length - 1], cand = sh.filter((q) => !used.has(q.id)); if (!cand.length) break;
    // 見る欄では、人の返事の間に未読の古典だけの問いを一度はさむ。
    const interlude = mix && out.length === 3 && out.every(q => tier(q, hasAi) === 2);
    const sc = (q) => BASE[tier(q, hasAi)] + (rd.has(q.id) ? 0 : UNREAD)
      + (interlude && !rd.has(q.id) && tier(q, hasAi) === 1 ? 120 : 0)
      + (interlude && q.id.startsWith('2c5265d4') && hasAi(q) && !liveReplies(q).length ? 3 : 0)
      + (mix && liveReplies(q).length ? editorScore(q, out.length) : 0)
      + (!prev || q.feel !== prev.feel || q.theme !== prev.theme ? 14 : 0)
      + (prev && q.feel !== prev.feel && q.theme !== prev.theme ? 1 : 0)
      + (prev && fromOf(q) && fromOf(q) === fromOf(prev) ? -3 : 0)
      + (prev && (q.text.length > 24) !== (prev.text.length > 24) ? 1 : 0);
    const best = cand.map((q, i) => [sc(q), i, q]).sort((a, b) => b[0] - a[0] || a[1] - b[1])[0][2];
    out.push(best); used.add(best.id);
  }
  return out.map((q) => q.id);
}
// web/look/c2.html の HOOKS から WORRY・QUIET を除いた許可リスト。
// 本文は持たず、先頭8桁 → [開始位置, 文字数]（Unicode コードポイント）。
const LIGHT = new Map([
  ["95761265", [0, 2]],
  ["7c7a1965", [0, 2]],
  ["2cf354ce", [0, 2]],
  ["add7bd19", [0, 2]],
  ["33c90349", [3, 6]],
  ["c220a5ae", [0, 2]],
  ["389910de", [10, 2]],
  ["2d268f27", [4, 4]],
  ["97902f6d", [4, 1]],
  ["8d74e72b", [4, 3]],
  ["0f69424e", [15, 2]],
  ["97ec51e5", [0, 4]],
  ["3f58dce1", [3, 5]],
  ["a8b94ffc", [0, 2]],
  ["c5ca0c51", [0, 1]],
  ["23c8c393", [0, 1]],
  ["593d4f5c", [7, 2]],
  ["ccb8bb46", [0, 2]],
  ["f26626f2", [0, 1]],
  ["72f62653", [0, 2]],
  ["1c6a15a6", [10, 2]],
  ["d0673535", [0, 4]],
  ["140a3c00", [0, 3]],
  ["6cadbef0", [0, 4]],
  ["1e6a0319", [6, 4]],
  ["ec1cf0b6", [0, 5]],
  ["290be538", [7, 2]],
  ["e581df82", [0, 5]],
  ["02e16d94", [4, 4]],
  ["8e5a8731", [0, 4]],
  ["d14efd16", [1, 3]],
  ["030e6f7f", [3, 4]],
  ["bc4e1ac3", [10, 4]],
  ["772126ce", [13, 2]],
  ["e783eae2", [6, 6]],
  ["02e61c64", [1, 4]],
  ["7c3bee4c", [9, 1]],
  ["65ec2778", [11, 1]],
  ["3ea84435", [0, 2]],
  ["0be95ed7", [0, 4]],
  ["5bf7ff6e", [4, 3]],
  ["e8d14d91", [6, 2]],
  ["7448af0d", [1, 2]],
  ["f71adfdd", [13, 3]],
  ["1553c7f0", [1, 5]],
  ["3377fe33", [0, 1]],
  ["5adcbf72", [3, 9]],
  ["9b72905c", [0, 5]],
  ["41a9a94e", [3, 2]],
  ["694fc358", [4, 2]],
  ["1307aa57", [4, 4]],
  ["47d1253c", [7, 3]],
  ["2c5265d4", [0, 5]],
  ["0db4b36d", [0, 2]],
  ["a282e9be", [0, 4]],
  ["84880fdf", [0, 3]],
  ["221cb295", [3, 3]],
  ["f3097588", [5, 4]],
  ["11a3e1dc", [0, 2]],
  ["10b21013", [0, 3]],
  ["8af34dca", [5, 4]],
  ["5caad546", [3, 3]],
  ["ccf43050", [3, 1]],
  ["4012c802", [0, 2]],
  ["14f26cc0", [8, 2]],
  ["57c2861a", [0, 4]],
  ["f33a81a7", [3, 1]],
  ["b2007030", [6, 3]],
  ["8b099fae", [0, 4]],
  ["0344c3cb", [0, 4]],
  ["2c604932", [12, 4]],
  ["598c90f1", [3, 1]],
  ["316855fc", [3, 2]],
]);
const QUIET = new Set(["21e71123","a8b93fcf","72c84db5","f812c007","3a4ab1d1","4a8e5a16","0159451f"]);
export const isQuiet = id => QUIET.has(id.slice(0,8));

export function posterWord({id, text, theme, rawFeel}) {
  const span = LIGHT.get(id.slice(0,8));
  if (!span || (rawFeel && rawFeel !== 'nande') || /恋|家族/.test(theme)) return '';
  const [start, length] = span, chars = Array.from(text);
  if (start + length > chars.length || /好き|恋|家|親|父|母|つら|悩|死|いじめ|不安|彼氏|彼女/.test(text)) return '';
  return chars.slice(start, start + length).join('');
}
