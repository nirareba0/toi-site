// web/js/experiments.mjs・web/js/reads.mjs・群つきの数（counts.mjs）・施策の判定（scripts/counts-report.mjs）
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { DEFS, assign, armTags, readPlans, judge, zScore } from "../js/experiments.mjs";
import { readIds, markRead, readRate, rateText } from "../js/reads.mjs";
import { makeTracker, totals, indicators } from "../js/counts.mjs";
import { formatReport } from "../../scripts/counts-report.mjs";
import { run } from "../../scripts/experiment.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const store = (init = {}) => { const m = new Map(Object.entries(init)); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m }; };
const ON = [{ id: "rr1", arms: ["off", "show"] }];

test("振り分け: 動いている施策だけ。前の群を保つ。止まった施策・群の違う施策は外す", () => {
  const local = store();
  const a = assign(local, ON, { rand: () => 0.9 });
  assert.deepEqual(a, { rr1: "show" });
  assert.deepEqual(assign(local, ON, { rand: () => 0 }), { rr1: "show" }, "2回目からは同じ群");
  assert.deepEqual(assign(local, [], {}), {}, "止まったら群なし");
  assert.deepEqual(assign(store(), [{ id: "rr1", arms: ["off", "show", "big"] }]), {}, "定義と群が違うものは入らない");
  assert.deepEqual(assign(store(), [{ id: "zz9", arms: ["a", "b"] }]), {}, "定義に無い施策は入らない");
  assert.deepEqual(assign(store(), ON, { rand: () => 0 }), { rr1: "off" });
  assert.deepEqual(assign(store({ "toi.exp": "{bad" }), ON, { rand: () => 0.1 }), { rr1: "off" }, "壊れた保存でも止まらない");
});

test("振り分け: ?exp=rr1:show で見本を見られる（施策が止まっていても）。知らない値は無視", () => {
  assert.deepEqual(assign(store(), [], { force: "rr1:show" }), { rr1: "show" });
  assert.deepEqual(assign(store(), [], { force: "rr1:big" }), {});
  assert.deepEqual(assign(store(), [], { force: "<script>" }), {});
  assert.deepEqual(armTags({ rr1: "show" }), ["rr1:show"]);
});

test("群が両方に半分ずつ（振り分けの偏り）", () => {
  let show = 0; for (let i = 0; i < 4000; i++) if (assign(store(), ON).rr1 === "show") show++;
  assert.ok(show > 1800 && show < 2200, String(show));
});

test("定義: id と群は DB の決まり（英小文字と数字12字・群は2〜4つ）に合う", () => {
  for (const [id, d] of Object.entries(DEFS)) {
    assert.match(id, /^[a-z0-9]{1,12}$/); assert.ok(d.arms.length >= 2 && d.arms.length <= 4);
    for (const a of d.arms) assert.match(a, /^[a-z0-9]{1,12}$/);
    assert.ok(d.about && d.about.length > 10, "何をする施策かを1文で");
  }
});

test("群つきの数: 群の外の +1 は今までどおり。群の +1 は名前つきでもう1つ。同じ訪問で2回は送らない", { skip: "本番の DB（main の next-counts.sql）に群と read_end・read3 が無い間は止める（2026-12-14 本番へ載せたとき）" }, () => {
  const sent = []; const t = makeTracker({ send: (...a) => { sent.push(a); }, session: store(), local: store(), side: () => "teen", src: () => "card", arms: () => ["rr1:show"] });
  t.open(); t.readEnd(); t.readEnd();
  assert.deepEqual(sent, [["open", "teen", "card"], ["open", "teen", "card", "rr1:show"], ["read_end", "teen", "card"], ["read_end", "teen", "card", "rr1:show"]]);
  const sent2 = []; makeTracker({ send: (...a) => { sent2.push(a); }, session: store(), local: store(), arms: () => { throw new Error("x"); } }).open();
  assert.deepEqual(sent2, [["open", "", ""]], "群が読めなくても、群の外の数は送る");
});

test("読み切った: その訪問で3つ目を読み切ったら read3。同じ問いを2回読んでも1つ", { skip: "本番の DB（main の next-counts.sql）に群と read_end・read3 が無い間は止める（2026-12-14 本番へ載せたとき）" }, () => {
  const sent = []; const t = makeTracker({ send: (e) => { sent.push(e); }, session: store(), local: store() });
  t.readEnd("a"); t.readEnd("a"); t.readEnd("b");
  assert.deepEqual(sent, ["read_end"]);
  t.readEnd("c"); t.readEnd("d");
  assert.deepEqual(sent, ["read_end", "read3"]);
});

test("区切りの1枚の「きょうはここまで」だけが stop（上の「とじる」は数えない）", () => {
  const html = read("web/index.html");
  assert.ok(html.includes('data-act="twClose" data-wend="1">きょうはここまで'));
  assert.ok(html.includes('if(t.dataset.wend) count("stop")'));
});

test("全体の数に、群つきの行を足さない", { skip: "本番の DB（main の next-counts.sql）に群と read_end・read3 が無い間は止める（2026-12-14 本番へ載せたとき）" }, () => {
  const rows = [{ event: "q_open", arm: "", n: 40 }, { event: "q_open", arm: "rr1:show", n: 20 }, { event: "read_end", arm: "", n: 10 }, { event: "read_end", arm: "rr1:show", n: 6 }];
  assert.equal(totals(rows).q_open, 40);
  const r = Object.fromEntries(indicators(rows).map((i) => [i.key, i]));
  assert.equal(r.read.rate, 10 / 40);
});

test("読み切った問い: 端末にだけ覚える。同じ問いは1回。消えた問いは割合に入れない", () => {
  const local = store();
  assert.equal(markRead(local, "q1"), true); assert.equal(markRead(local, "q1"), false); markRead(local, "q2"); markRead(local, "gone");
  assert.deepEqual(readIds(local), ["q1", "q2", "gone"]);
  assert.deepEqual(readRate(local, ["q1", "q2", "q3", "q4"]), { read: 2, total: 4, pct: 50 });
  assert.equal(markRead(local, ""), false); assert.equal(markRead(local, 3), false);
  assert.deepEqual(readIds(store({ "toi.read": "{bad" })), []);
});

test("読了率の文: 0問なら出さない。1問なら 1% 以上。ぜんぶ読むまで 100% と出さない", () => {
  const ids = Array.from({ length: 107 }, (_, i) => "q" + i), local = store();
  assert.equal(rateText(readRate(local, ids)), "");
  markRead(local, "q0");
  assert.equal(rateText(readRate(local, ids)), "読んだ問い 1／107（1%）");
  for (const id of ids.slice(1, 106)) markRead(local, id);
  assert.equal(readRate(local, ids).pct, 99);
  assert.match(rateText(readRate(local, ids), "end"), /99% を読んだ（106／107）/);
  markRead(local, "q106");
  assert.equal(rateText(readRate(local, ids)), "いま読める問いを、ぜんぶ読んだ（107問）");
  for (const w of ["teaser", "end"]) assert.doesNotMatch(rateText({ read: 3, total: 10, pct: 30 }, w), /バッジ|達成|連続|ランク/);
});

const PLAN = { id: "rr1", control: "off", treatment: "show", primary: { label: "3つ目まで進んだ", num: ["q3"], den: "q_open" },
  guards: [{ label: "自分の問いになった", num: ["note_after", "ask_after"], den: "q_open", maxDrop: 3 }], minDenom: 100, adopt: 5, drop: 0 };
const rowsOf = (c, t) => [...Object.entries(c).map(([event, n]) => ({ event, arm: "rr1:off", n })), ...Object.entries(t).map(([event, n]) => ({ event, arm: "rr1:show", n }))];

test("判定: 分母が足りないうちは判定しない", () => {
  assert.equal(judge(rowsOf({ q_open: 99, q3: 10 }, { q_open: 300, q3: 90 }), PLAN).verdict, "まだ少ない");
});
test("判定: 主な数が線を超えて上がり、偶然とは言いにくい → 続ける", () => {
  const j = judge(rowsOf({ q_open: 400, q3: 80 }, { q_open: 400, q3: 120 }), PLAN);
  assert.equal(j.verdict, "続ける"); assert.ok(Math.abs(j.diff - 10) < 1e-9); assert.ok(j.z > 1.64);
});
test("判定: 上がっても、守る数が許すより下がったら → やめる", () => {
  const j = judge(rowsOf({ q_open: 400, q3: 80, note_after: 40 }, { q_open: 400, q3: 120, note_after: 20 }), PLAN);
  assert.equal(j.verdict, "やめる"); assert.match(j.why, /自分の問いになった/);
});
test("判定: 上がらない → やめる。少し上がったが差がはっきりしない → はっきりしない", () => {
  assert.equal(judge(rowsOf({ q_open: 400, q3: 80 }, { q_open: 400, q3: 78 }), PLAN).verdict, "やめる");
  assert.equal(judge(rowsOf({ q_open: 120, q3: 24 }, { q_open: 120, q3: 30 }), PLAN).verdict, "はっきりしない");
});
test("z: 差が無ければ 0、分母が 0 でも落ちない", () => {
  assert.equal(zScore(10, 100, 10, 100), 0); assert.equal(zScore(0, 0, 1, 1), 0);
});

test("台帳から線を読む: ```json の塊のうち id のあるものだけ", () => {
  const md = "# 台帳\n\n```json\n" + JSON.stringify(PLAN) + "\n```\n\n```json\n{\"note\":1}\n```\n\n```json\n{bad\n```\n";
  assert.deepEqual(readPlans(md).map((p) => p.id), ["rr1"]);
});

test("運営の読みもの: 施策の節（群ごとの数・判定）。台帳が無ければ数だけ", { skip: "本番の DB（main の next-counts.sql）に群と read_end・read3 が無い間は止める（2026-12-14 本番へ載せたとき）" }, () => {
  const data = { from: "2026-12-01", to: "2026-12-28", rows: rowsOf({ open: 500, q_open: 400, q3: 80, read_end: 100 }, { open: 500, q_open: 400, q3: 120, read_end: 160 }),
    experiments: [{ id: "rr1", arms: ["off", "show"], active: true, started: "2026-12-06", ends: null }] };
  const txt = formatReport(data, [PLAN]);
  assert.match(txt, /施策 rr1（動いている・2026-12-06 から）/);
  assert.match(txt, /群 show: 開いた 500・問いを開いた 400・読み切った 160/);
  assert.match(txt, /判定: 続ける/);
  assert.match(formatReport(data, []), /台帳にこの施策の線が無い/);
  assert.match(txt, /まだ1件も|出来事/);
  assert.doesNotMatch(txt, /1000  開いた/, "群つきの行を全体の数に足していない");
});

test("施策を始める道具: 群は定義から取る。定義に無い施策は止める", async () => {
  const calls = []; const rpc = async (fn, args) => { calls.push([fn, args]); return fn === "staff_counts" ? { experiments: [] } : { id: args.p_id, arms: args.p_arms, active: args.p_active, started: "2026-12-06", ends: args.p_ends }; };
  assert.match(await run({ rpc, token: "t", argv: ["--start", "rr1", "--ends", "2027-01-09"] }), /rr1: 始めた（群 off／show・2026-12-06 から 2027-01-09 まで）/);
  assert.deepEqual(calls.at(-1), ["staff_experiment", { p_token: "t", p_id: "rr1", p_arms: ["off", "show"], p_active: true, p_ends: "2027-01-09" }]);
  assert.match(await run({ rpc, token: "t", argv: ["--stop", "rr1"] }), /止めた/);
  await assert.rejects(run({ rpc, token: "t", argv: ["--start", "zz9"] }), /DEFS に無い/);
  await assert.rejects(run({ rpc, token: "t", argv: ["--start", "rr1", "--ends", "1/9"] }), /YYYY-MM-DD/);
  assert.match(await run({ rpc, token: "t", argv: [] }), /rr1（群: off／show）まだ始めていない/);
});

test("画面（index.html）: 群と読み切りの部品を読み、群の外の数は群なしで送る。手元置きにも入っている", { skip: "本番の DB（main の next-counts.sql）に群と read_end・read3 が無い間は止める（2026-12-14 本番へ載せたとき）" }, () => {
  const html = read("web/index.html"), sw = read("web/sw.js");
  assert.ok(html.includes('import("./js/experiments.mjs")') && html.includes('import("./js/reads.mjs")'));
  assert.ok(html.includes('rpc("next_experiments_on"'), "動いている施策を聞いていない");
  assert.ok(html.includes("if(arm) b.p_arm=arm"), "群の外の +1 に p_arm を付けない（前の版の DB でも落ちない）");
  assert.ok(html.includes('data-rd="'), "開いて読む画面に、読み切りの印が無い");
  assert.doesNotMatch(html, /RDM\.rateText|data-rr="/, "中高生に自分の読了率を出さない");
  for (const f of ["js/experiments.mjs", "js/reads.mjs"]) assert.ok(sw.includes(`'${f}'`), `sw.js の SHELL に ${f} が無い`);
});
