// web/js/counts.mjs: 個人を見分けない数の、端末の側（supabase/next-counts.sql）
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { EVENTS, makeTracker, setNoCount, dayKey, daysBetween, indicators, totals, MIN_DENOM, INDICATORS } from "../js/counts.mjs";
import { formatReport } from "../../scripts/counts-report.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const store = (init = {}) => { const m = new Map(Object.entries(init)); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m }; };
const DAY = 864e5, T0 = new Date(2026, 11, 4, 12).getTime();
function setup({ session = store(), local = store(), now = T0, side = "teen", src = "card" } = {}) {
  const sent = []; const t = makeTracker({ send: (e, s, r) => { sent.push([e, s, r]); }, session, local, now: () => now, side: () => side, src: () => src });
  return { t, sent, names: () => sent.map((x) => x[0]), session, local };
}

test("出来事の名前: next-counts.sql の toi_next_count_events と同じ並び（2か所でずらさない）", () => {
  const m = read("supabase/next-counts.sql").match(/function toi_next_count_events[\s\S]*?select array\[([\s\S]*?)\];/);
  assert.ok(m, "next-counts.sql に toi_next_count_events が無い");
  assert.deepEqual(m[1].split(",").map((s) => s.trim().replace(/'/g, "")), EVENTS);
});

test("指標が使う出来事は、ぜんぶ受ける名前の中にある", () => {
  for (const i of INDICATORS) for (const e of [...i.num, i.den]) assert.ok(EVENTS.includes(e), e);
});

test("1回の訪問で、同じ出来事は1回だけ送る。側と入口が付く", () => {
  const { t, sent } = setup();
  assert.equal(t.hit("think"), true); assert.equal(t.hit("think"), false);
  assert.deepEqual(sent, [["think", "teen", "card"]]);
  assert.equal(t.hit("なんでも"), false, "知らない名前は送らない");
});

test("読み込み直しても（同じタブ）、送った印と開いた問いは続く", () => {
  const session = store(), a = setup({ session });
  a.t.hit("open"); a.t.question("q1", "生き方", true);
  const b = setup({ session });
  b.t.hit("open"); b.t.question("q2", "生き方", false);
  assert.deepEqual(b.names(), ["q2"], "open・q_open は送り直さず、2つ目だけ");
});

test("広がり: 2つ目・3つ目の別の問い、違う分野、を端末の中で数える", () => {
  const { t, names } = setup();
  t.question("q1", "生き方", false);
  assert.deepEqual(names(), ["q_open"]);
  t.question("q1", "生き方", true);            // 同じ問いを開き直しても増えない。返事が出たら view
  assert.deepEqual(names(), ["q_open", "view"]);
  t.question("q2", "生き方", true);
  assert.deepEqual(names(), ["q_open", "view", "q2"]);
  t.question("q3", "学校・勉強", true);
  assert.deepEqual(names(), ["q_open", "view", "q2", "q3", "cross"]);
  assert.deepEqual(t.seen(), ["q1", "q2", "q3"]);
});

test("分野の無い問いだけでは、分野をまたいだことにしない", () => {
  const { t, names } = setup();
  t.question("q1", "", true); t.question("q2", "", true); t.question("q3", "生き方", true);
  assert.ok(!names().includes("cross"));
});

test("自分の問いになる: 人の問いを読んだあとのノート・問いだけ after が付く", () => {
  const a = setup(); a.t.note(); a.t.ask();
  assert.deepEqual(a.names(), ["ask"], "読む前のノートは数えない。問いは ask だけ");
  const b = setup(); b.t.question("q1", "生き方", true); b.t.note(); b.t.ask();
  assert.deepEqual(b.names(), ["q_open", "view", "note_after", "ask", "ask_after"]);
});

test("また来た: 前に開いた日が、きょうより前で7日以内のときだけ。日付は端末の中だけ", () => {
  const first = setup(); first.t.open();
  assert.deepEqual(first.names(), ["open"]);
  assert.equal(first.local.getItem("toi.lastDay"), dayKey(T0));
  const same = setup({ local: store({ "toi.lastDay": dayKey(T0) }) }); same.t.open();
  assert.deepEqual(same.names(), ["open"], "同じ日は数えない");
  const d3 = setup({ local: store({ "toi.lastDay": dayKey(T0 - 3 * DAY) }) }); d3.t.open({ standalone: true });
  assert.deepEqual(d3.names(), ["open", "standalone", "back7"]);
  const d9 = setup({ local: store({ "toi.lastDay": dayKey(T0 - 9 * DAY) }) }); d9.t.open();
  assert.deepEqual(d9.names(), ["open"], "8日より前は数えない");
  assert.equal(daysBetween("2026-12-28", "2027-01-03"), 6);
});

test("送るのは名前・側・入口だけ（問いの id・分野・日付は送らない）", () => {
  const { t, sent } = setup();
  t.open(); t.question("11111111-2222-3333-4444-555555555555", "恋・好き", true); t.note();
  for (const row of sent) { assert.equal(row.length, 3); assert.ok(EVENTS.includes(row[0])); assert.equal(row[1], "teen"); assert.equal(row[2], "card"); }
});

test("数えない端末: 印があれば何も送らない。外せば送る", () => {
  const local = store(); setNoCount(local, true);
  const a = setup({ local }); a.t.open(); a.t.question("q1", "生き方", true);
  assert.deepEqual(a.sent, []);
  setNoCount(local, false);
  const b = setup({ local }); b.t.hit("think");
  assert.deepEqual(b.names(), ["think"]);
});

test("送る先が落ちても、保存できなくても、画面は止めない", () => {
  const bad = { getItem: () => { throw new Error("x"); }, setItem: () => { throw new Error("x"); }, removeItem: () => {} };
  const t = makeTracker({ send: () => { throw new Error("net"); }, session: bad, local: bad });
  assert.doesNotThrow(() => { t.open(); t.question("q1", "生き方", true); t.note(); t.ask(); });
  const t2 = makeTracker({ send: () => Promise.reject(new Error("net")), session: store(), local: store() });
  assert.doesNotThrow(() => t2.hit("open"));
});

test("指標: 分母が少ないあいだは割り算をしない。側で絞れる", () => {
  const rows = [{ event: "q_open", side: "teen", src: "", n: 30 }, { event: "q_open", side: "adult", src: "", n: 10 }, { event: "q2", side: "teen", src: "", n: 12 },
    { event: "view", side: "teen", src: "", n: 24 }, { event: "more", side: "teen", src: "", n: 6 }, { event: "note_after", side: "teen", src: "", n: 3 }, { event: "ask_after", side: "teen", src: "", n: 3 }];
  assert.equal(totals(rows).q_open, 40);
  const all = Object.fromEntries(indicators(rows).map((i) => [i.key, i]));
  assert.equal(all.next.rate, 12 / 40); assert.equal(all.own.num, 6); assert.equal(all.more.rate, 6 / 24);
  const adult = Object.fromEntries(indicators(rows, { filter: (r) => r.side === "adult" }).map((i) => [i.key, i]));
  assert.equal(adult.next.den, 10); assert.equal(adult.next.rate, null, "分母 " + MIN_DENOM + " 未満");
});

test("運営の読みもの: 0件のとき・少ないとき・入口ごと", () => {
  assert.match(formatReport({ from: "2026-12-01", to: "2026-12-04", rows: [] }), /まだ1件もありません/);
  const txt = formatReport({ from: "2026-12-01", to: "2026-12-04", rows: [{ day: "2026-12-04", event: "open", side: "teen", src: "corner-card", n: 3 },
    { day: "2026-12-04", event: "open", side: "", src: "", n: 2 }, { day: "2026-12-04", event: "q_open", side: "teen", src: "", n: 2 }, { day: "2026-12-04", event: "q2", side: "teen", src: "", n: 1 }] });
  assert.match(txt, /5  開いた（3／0）/); assert.match(txt, /3  corner-card/); assert.match(txt, /次の問いへ進んだ: 1 ／ 2（まだ少ない）/);
});

test("画面（index.html）: counts.mjs を読みこみ、手元置き（sw.js）にも入っている", () => {
  const html = read("web/index.html"), sw = read("web/sw.js");
  assert.ok(html.includes('import("./js/counts.mjs")'), "index.html が counts.mjs を読んでいない");
  assert.ok(html.includes("/rest/v1/rpc/next_count"), "index.html が next_count を呼んでいない");
  assert.ok(sw.includes("'js/counts.mjs'"), "sw.js の SHELL に js/counts.mjs が無い");
});

// ---- 2026-12-11 の見直しで足した ----
import { cleanSrc } from "../js/counts.mjs";

test("同じタブのまま日が変わったら、その日の分として数え直す（表は1日ごと）", () => {
  let now = T0; const sent = []; const session = store(), local = store();
  const mk = () => makeTracker({ send: (e) => { sent.push(e); }, session, local, now: () => now });
  const t = mk(); t.open(); t.question("q1", "生き方", true); t.question("q2", "恋・好き", false);
  assert.deepEqual(sent, ["open", "q_open", "view", "q2", "cross"]);
  now = T0 + DAY; sent.length = 0;
  const t2 = mk();   // 次の日に、同じタブで読み込み直した
  t2.open(); t2.question("q3", "生き方", true);
  assert.deepEqual(sent, ["open", "back7", "q_open", "view"], "前の日に開いた問いは、きょうの「2つ目」に数えない");
  now = T0 + 2 * DAY; sent.length = 0;
  t2.hit("think");   // 読み込み直さずに日をまたいでも、その日の1回目として送る
  t2.hit("think");
  assert.deepEqual(sent, ["think"]);
});

test("入口（?src=）は決まった形だけ送る。メールアドレスのような文字列はサーバーへ出さない", () => {
  assert.equal(cleanSrc("Corner-Card"), "corner-card");
  for (const bad of ["yamada.taro@example.com", "a b", "x".repeat(25), "カード", "a\nb", "", null, undefined]) assert.equal(cleanSrc(bad), "", String(bad));
  const sent = []; const t = makeTracker({ send: (e, s, r) => { sent.push(r); }, session: store(), local: store(), src: () => "yamada.taro@example.com" });
  t.open(); assert.deepEqual(sent, [""]);
});

test("画面（index.html）: 入口の値は形を確かめてから覚える。80字を超えて進めなかった「次へ」は think に数えない", () => {
  const html = read("web/index.html");
  assert.ok(html.includes('m.cleanSrc(p.get("src"))'), "?src= を形を確かめずに覚えている");
  assert.ok(!/setItem\("toi\.src",p\.get\("src"\)\)/.test(html), "?src= の生の値を覚えている");
  const i = html.indexOf('stepWarn("80字までにしてね"); return; }'), j = html.indexOf('count("think");', i);
  assert.ok(i > 0 && j > i && j - i < 80, "中高生の think が、字数の確かめより前にある");
});
