// 個人を見分けない数（supabase/next-counts.sql）の、端末の側。
// 「同じ人が次へ進んだか」は端末の中で数え、サーバーへは決まった名前の出来事の +1 だけを送る。
//   - 1回の訪問（タブを開いてから閉じるまで）で、同じ出来事は1回だけ送る
//   - どの問いを開いたかは sessionStorage の中だけ（送らない）。前に開いた日は localStorage の日付だけ（送らない）
//   - 使う人に、自分の数は見せない
// 出来事の名前は supabase/next-counts.sql の toi_next_count_events と同じ（web/tests/counts.test.mjs が突き合わせる）。

export const EVENTS = ['open', 'q_open', 'view', 'more', 'q2', 'q3', 'cross', 'next_tap', 'note_after', 'ask_after',
  'think', 'ask', 'reply', 'stop', 'back7', 'notify', 'standalone', 'push_ok'];

const KEY = 'toi.counts', LAST = 'toi.lastDay', OFF = 'toi.nocount';
const pad = (n) => String(n).padStart(2, '0');
/** その端末の時計での日付（YYYY-MM-DD） */
export function dayKey(ms) { const d = new Date(ms); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
/** 2つの日付（YYYY-MM-DD）のあいだの日数 */
export function daysBetween(a, b) { const t = (s) => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); }; return Math.round((t(b) - t(a)) / 864e5); }

/** 入口（?src=）の形: 英小文字・数字・ハイフン 24字まで（next-counts.sql と同じ）。合わないものは空にして、サーバーへ送らない */
export function cleanSrc(s) { const v = String(s == null ? '' : s).toLowerCase(); return /^[a-z0-9-]{1,24}$/.test(v) ? v : ''; }

const get = (st, k) => { try { return st.getItem(k); } catch (e) { return null; } };
const set = (st, k, v) => { try { st.setItem(k, v); } catch (e) { /* 保存できない端末でも、画面は止めない */ } };

/**
 * send(event, side, src): サーバーへ +1 を送る関数（失敗しても投げない）
 * session／local: sessionStorage／localStorage と同じ形のもの
 * side(): いまの側（'teen'／'adult'／''）。src(): 入口（?src=）
 */
export function makeTracker({ send, session, local, now = () => Date.now(), side = () => '', src = () => '' }) {
  let st; try { st = JSON.parse(get(session, KEY)) || {}; } catch (e) { st = {}; }
  st.sent = st.sent || {}; st.qs = st.qs || []; st.themes = st.themes || [];
  const persist = () => set(session, KEY, JSON.stringify(st));
  const off = () => get(local, OFF) === '1';
  // 表は1日ごとなので、同じタブのまま日が変わったら、送った印と開いた問いを空にして数え直す
  function roll() { const d = dayKey(now()); if (st.day !== d) { st.day = d; st.sent = {}; st.qs = []; st.themes = []; persist(); } }
  function hit(ev) {
    roll();
    if (!EVENTS.includes(ev) || st.sent[ev] || off()) return false;
    st.sent[ev] = 1; persist();
    try { const p = send(ev, side(), cleanSrc(src())); if (p && p.catch) p.catch(() => {}); } catch (e) { /* 数えられなくても、画面は止めない */ }
    return true;
  }
  return {
    hit,
    /** 開いた。前に開いた日が、きょうより前で7日以内なら back7 も */
    open({ standalone = false } = {}) {
      roll();
      const today = dayKey(now()), last = get(local, LAST);
      hit('open'); if (standalone) hit('standalone');
      if (last && /^\d{4}-\d{2}-\d{2}$/.test(last)) { const d = daysBetween(last, today); if (d >= 1 && d <= 7) hit('back7'); }
      set(local, LAST, today);
    },
    /** 人の問いを1つ開いた。hasView: 人の返事か古典の言葉が読める形で出た */
    question(id, theme, hasView) {
      if (!id) return;
      roll();
      if (!st.qs.includes(id)) { st.qs.push(id); if (theme && !st.themes.includes(theme)) st.themes.push(theme); persist(); }
      hit('q_open'); if (hasView) hit('view');
      if (st.qs.length >= 2) hit('q2'); if (st.qs.length >= 3) hit('q3');
      if (st.themes.length >= 2) hit('cross');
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
  { key: 'next',  label: '次の問いへ進んだ',       num: ['q2'],                      den: 'q_open' },
  { key: 'deep',  label: '3つ目まで進んだ',        num: ['q3'],                      den: 'q_open' },
  { key: 'cross', label: '分野をまたいだ',         num: ['cross'],                   den: 'q_open' },
  { key: 'own',   label: '自分の問いになった',     num: ['note_after', 'ask_after'], den: 'q_open' },
  { key: 'more',  label: '出どころまで読んだ',     num: ['more'],                    den: 'view' },
];
/** rows: [{event, side, src, n}]。filter で側や入口を絞れる */
export function totals(rows, filter = () => true) {
  const t = {}; for (const r of rows) { if (!filter(r)) continue; t[r.event] = (t[r.event] || 0) + Number(r.n || 0); } return t;
}
export function indicators(rows, { minDenom = MIN_DENOM, filter } = {}) {
  const t = totals(rows, filter);
  return INDICATORS.map((i) => { const num = i.num.reduce((s, e) => s + (t[e] || 0), 0), den = t[i.den] || 0;
    return { key: i.key, label: i.label, num, den, rate: den >= minDenom ? num / den : null }; });
}
