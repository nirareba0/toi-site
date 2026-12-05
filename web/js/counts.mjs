// 個人を見分けない数（supabase/next-counts.sql）の、端末の側。
// 「同じ人が次へ進んだか」は端末の中で数え、サーバーへは決まった名前の出来事の +1 だけを送る。
//   - 1回の訪問（タブを開いてから閉じるまで）で、同じ出来事は1回だけ送る
//   - どの問いを開いたかは sessionStorage の中だけ（送らない）。前に開いた日は localStorage の日付だけ（送らない）
//   - 施策の群（web/js/experiments.mjs）に入っている端末は、同じ +1 を群の名前つきでもう1つ送る（群の外の数は変わらない）
// 出来事の名前は supabase/next-counts.sql の toi_next_count_events と同じ（web/tests/counts.test.mjs が突き合わせる）。

export const EVENTS = ['open', 'q_open', 'view', 'more', 'q2', 'q3', 'cross', 'next_tap', 'note_after', 'ask_after',
  'think', 'ask', 'reply', 'stop', 'back7', 'notify', 'standalone', 'push_ok', 'read_end', 'read3'];

const KEY = 'toi.counts', LAST = 'toi.lastDay', OFF = 'toi.nocount';
const pad = (n) => String(n).padStart(2, '0');
/** その端末の時計での日付（YYYY-MM-DD） */
export function dayKey(ms) { const d = new Date(ms); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
/** 2つの日付（YYYY-MM-DD）のあいだの日数 */
export function daysBetween(a, b) { const t = (s) => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); }; return Math.round((t(b) - t(a)) / 864e5); }

const get = (st, k) => { try { return st.getItem(k); } catch (e) { return null; } };
const set = (st, k, v) => { try { st.setItem(k, v); } catch (e) { /* 保存できない端末でも、画面は止めない */ } };

/**
 * send(event, side, src[, arm]): サーバーへ +1 を送る関数（失敗しても投げない）。群の外の数は arm を付けずに呼ぶ
 * session／local: sessionStorage／localStorage と同じ形のもの
 * side(): いまの側（'teen'／'adult'／''）。src(): 入口（?src=）。arms(): この端末が入っている群（['rr1:show'] など）
 */
export function makeTracker({ send, session, local, now = () => Date.now(), side = () => '', src = () => '', arms = () => [] }) {
  let st; try { st = JSON.parse(get(session, KEY)) || {}; } catch (e) { st = {}; }
  st.sent = st.sent || {}; st.qs = st.qs || []; st.themes = st.themes || []; st.rd = st.rd || [];
  const persist = () => set(session, KEY, JSON.stringify(st));
  const off = () => get(local, OFF) === '1';
  const fire = (args) => { try { const p = send(...args); if (p && p.catch) p.catch(() => {}); } catch (e) { /* 数えられなくても、画面は止めない */ } };
  function hit(ev) {
    if (!EVENTS.includes(ev) || st.sent[ev] || off()) return false;
    st.sent[ev] = 1; persist();
    const sd = side(), sr = src();
    fire([ev, sd, sr]);
    let a = []; try { a = arms() || []; } catch (e) { a = []; }
    for (const arm of a) fire([ev, sd, sr, arm]);
    return true;
  }
  return {
    hit,
    /** 開いた。前に開いた日が、きょうより前で7日以内なら back7 も */
    open({ standalone = false } = {}) {
      const today = dayKey(now()), last = get(local, LAST);
      hit('open'); if (standalone) hit('standalone');
      if (last && /^\d{4}-\d{2}-\d{2}$/.test(last)) { const d = daysBetween(last, today); if (d >= 1 && d <= 7) hit('back7'); }
      set(local, LAST, today);
    },
    /** 人の問いを1つ開いた。hasView: 人の返事か古典の言葉が読める形で出た */
    question(id, theme, hasView) {
      if (!id) return;
      if (!st.qs.includes(id)) { st.qs.push(id); if (theme && !st.themes.includes(theme)) st.themes.push(theme); persist(); }
      hit('q_open'); if (hasView) hit('view');
      if (st.qs.length >= 2) hit('q2'); if (st.qs.length >= 3) hit('q3');
      if (st.themes.length >= 2) hit('cross');
    },
    /** 人の問いを1つ、返事まで読み切った（決めるのは index.html の gotRead）。この訪問で3つ読み切ったら read3 も。送るのは +1 だけで、どの問いかは送らない */
    readEnd(id) {
      if (id && !st.rd.includes(id)) { st.rd.push(id); persist(); }
      hit('read_end'); if (st.rd.length >= 3) hit('read3');
    },
    /** この訪問で、人の問いを読んだか */
    hasRead: () => st.qs.length > 0,
    /** この訪問で開いた問い（次に出す問いから外すため。送らない） */
    seen: () => st.qs.slice(),
    note() { if (st.qs.length) hit('note_after'); },
    ask() { hit('ask'); if (st.qs.length) hit('ask_after'); },
  };
}

/** 数えない端末にする／戻す（運営や作る人の端末。?nocount=1 ／ ?nocount=0） */
export function setNoCount(local, on) { if (on) set(local, OFF, '1'); else { try { local.removeItem(OFF); } catch (e) { /* 何もしない */ } } }

// ---- 読む側（運営）: 行の集まりから、指標を出す ----
export const MIN_DENOM = 20;   // 分母がこれより少ない日・期間は、割り算をしない（数だけ見せる）
export const INDICATORS = [
  { key: 'view',  label: '見方に触れた',           num: ['view'],                    den: 'q_open' },
  { key: 'read',  label: '1問を読み切った',        num: ['read_end'],                den: 'q_open' },
  { key: 'read3', label: '3問を読み切った',        num: ['read3'],                   den: 'q_open' },
  { key: 'next',  label: '次の問いへ進んだ',       num: ['q2'],                      den: 'q_open' },
  { key: 'deep',  label: '3つ目まで進んだ',        num: ['q3'],                      den: 'q_open' },
  { key: 'cross', label: '分野をまたいだ',         num: ['cross'],                   den: 'q_open' },
  { key: 'own',   label: '自分の問いになった',     num: ['note_after', 'ask_after'], den: 'q_open' },
  { key: 'more',  label: '出どころまで読んだ',     num: ['more'],                    den: 'view' },
  { key: 'stop',  label: '自分で区切って終えた',   num: ['stop'],                    den: 'q_open' },
  { key: 'back',  label: '7日以内にまた来た',      num: ['back7'],                   den: 'open' },
];
/** 群の外の行だけ（施策の群つきの行は、同じ +1 の写しなので、全体の数に足さない） */
export const outside = (r) => !r.arm;
/** rows: [{event, side, src, arm, n}]。filter で側や入口や群を絞れる。既定は群の外の行だけ */
export function totals(rows, filter = outside) {
  const t = {}; for (const r of rows) { if (!filter(r)) continue; t[r.event] = (t[r.event] || 0) + Number(r.n || 0); } return t;
}
export function indicators(rows, { minDenom = MIN_DENOM, filter } = {}) {
  const t = totals(rows, filter);
  return INDICATORS.map((i) => { const num = i.num.reduce((s, e) => s + (t[e] || 0), 0), den = t[i.den] || 0;
    return { key: i.key, label: i.label, num, den, rate: den >= minDenom ? num / den : null }; });
}
