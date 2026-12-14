// web/js/watch.mjs — ただ見る欄の並べ方（12-05 本人「問いがループしているのと、回答がまだない問いは優先順位は下げたいね」）
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { watchOrder, tier, W_N, posterWord, isQuiet } from "../js/watch.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const R = (from = "大人") => [{ status: "live", from, text: "返事" }];
// 返事あり5・古典だけ3・何も無い6。気持ちと分野はばらばら
const FEELS = ["moya", "ira", "kana", "fuan"], THEMES = ["家", "学校", "友だち"];
const mk = (id, i, kind) => ({ id, feel: FEELS[i % 4], theme: THEMES[i % 3], text: i % 2 ? "短い問い" : "これは二十五字をこえる、少し長めの問いの文です", replies: kind === "r" ? R("人" + (i % 3)) : [{ status: "pending", from: "x" }], ai: kind === "a" });
const POOL = [
  ...[0, 1, 2, 3, 4].map((i) => mk("r" + i, i, "r")),
  ...[5, 6, 7].map((i) => mk("a" + i, i, "a")),
  ...[8, 9, 10, 11, 12, 13].map((i) => mk("n" + i, i, "n")),
];
const hasAi = (q) => q.ai;
const seq = (seed) => { let a = seed; return () => ((a = (a * 9301 + 49297) % 233280) / 233280); };

test("段: 人の返事 → 古典だけ → 何も無い（審査待ちの返事は数えない）", () => {
  assert.equal(tier(POOL[0], hasAi), 2);
  assert.equal(tier(POOL[5], hasAi), 1);
  assert.equal(tier(POOL[8], hasAi), 0);
});

test("返事のある問いが先、まだ何も無い問いは最後（どの乱数でも）", () => {
  for (let s = 1; s < 40; s++) {
    const ids = watchOrder(POOL, { hasAi, rand: seq(s) });
    assert.equal(ids.length, W_N);
    assert.deepEqual(ids.slice(0, 5).map((x) => x[0]), ["r", "r", "r", "r", "r"], "はじめの5枚は返事つき");
    assert.deepEqual(ids.slice(5).map((x) => x[0]), ["a", "a"], "続けて古典だけ。何も無い問いはまだ出ない");
  }
});

test("見た問いは並べない。見ていない問いが尽きたら短くなり、最後は空（ループしない）", () => {
  const seen = [];
  const sets = [];
  for (let k = 0; k < 4; k++) {
    const ids = watchOrder(POOL, { hasAi, skip: seen, rand: seq(k + 3) });
    ids.forEach((id) => assert.ok(!seen.includes(id), "同じ問いが2回出た: " + id));
    sets.push(ids); seen.push(...ids);
  }
  assert.deepEqual(sets.map((s) => s.length), [7, 7, 0, 0]);
  assert.equal(new Set(seen).size, POOL.length, "全部1回ずつ");
  assert.ok(sets[1].slice(-6).every((id) => id[0] === "n"), "何も無い問いは2回目の後ろ");
});

test("同じ段では、前の訪問で読み切っていない問いが先", () => {
  const read = ["r0", "r1", "r2"];
  for (let s = 1; s < 20; s++) {
    const ids = watchOrder(POOL, { hasAi, read, rand: seq(s) });
    assert.deepEqual(ids.slice(0, 2).sort(), ["r3", "r4"], "読んでいない返事つきが先頭");
    assert.deepEqual(ids.slice(2, 5).map((x) => x[0]), ["a", "a", "a"], "読んでいない古典だけが、読んだ返事つきより先");
    assert.deepEqual(ids.slice(5).sort(), ["r0", "r1", "r2"].filter((x) => ids.includes(x)).sort());
    assert.ok(!ids.some((id) => id[0] === "n"), "何も無い問いは、読んだ問いより後ろ");
  }
});

test("first は見ていても先頭に置く。first の問いが無ければ無視", () => {
  const ids = watchOrder(POOL, { hasAi, first: "n9", skip: ["n9"], rand: seq(5) });
  assert.equal(ids[0], "n9");
  assert.equal(ids.length, W_N);
  assert.equal(watchOrder(POOL, { hasAi, first: "nope", rand: seq(5) })[0][0], "r");
});

test("画面: 部品を読み、区切りの1枚は見ていない問いが無いと「もう少し見る」を出さない・sw の殻に入っている", () => {
  const html = fs.readFileSync(path.join(root, "web/index.html"), "utf8");
  assert.match(html, /import\("\.\/js\/watch\.mjs"\)/);
  assert.match(html, /const more=watchLeft\(\)/);
  assert.match(html, /\(more\?'<button[^']*data-act="twMore"/);
  assert.match(fs.readFileSync(path.join(root, "web/sw.js"), "utf8"), /'js\/watch\.mjs'/);
});

test("C2 の WORRY・QUIET と未分類は全文だけ。軽い語の位置は C2 と一致する", () => {
  const c2 = fs.readFileSync(path.join(root, "web/look/c2.html"), "utf8");
  const table = name => JSON.parse(c2.match(new RegExp("const " + name + "=(.*?);"))[1]);
  const worry = table("WORRY"), quiet = table("QUIET");
  assert.equal(worry.length, 33);
  assert.equal(quiet.length, 7);
  const text = "🌱あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろ";
  for (const id of [...quiet, ...worry, "unknown0"]) {
    assert.equal(posterWord({id:id+"-test",text}), "");
    assert.equal(isQuiet(id+"-test"), quiet.includes(id));
  }
  for (const [id,[pos,len]] of Object.entries(table("HOOKS"))) {
    const expected = worry.includes(id) || quiet.includes(id) ? "" : Array.from(text).slice(pos,pos+len).join("");
    assert.equal(posterWord({id:id+"-test",text}), expected, id);
  }
});

test("軽い語の表にあっても、恋・家・つらい気持ちや範囲外の語は強調しない", () => {
  const id = "95761265-test";
  for (const body of ["好きぴ", "恋の話", "家に帰りたくない", "消えたいほどつらい", "あ"]) {
    assert.equal(posterWord({id, text:body}), "");
  }
  assert.equal(posterWord({id,text:"電車のこと",rawFeel:"fuan"}), "");
  assert.equal(posterWord({id,text:"電車のこと",theme:"恋・好き"}), "");
});

test("挿絵のある問いも公開候補だけ。人の返事の間に未読の古典を置き、次の入口では見た問いを使わない", () => {
  const ids = ["1e6a0319","1c6a15a6","389910de","a8b94ffc"];
  const pool = POOL.concat(ids.map((id,i) => mk(id,i,"r")));
  const choose = skip => watchOrder(pool, { hasAi, mix:true, skip, rand:seq(9) });
  const first = choose([]);
  assert.deepEqual(first.slice(0,3),ids.slice(0,3));
  assert.ok(first[3].startsWith("a"));
  const second = choose(first);
  assert.equal(second[0],ids[3]);
  assert.ok(!second.some(id => first.includes(id)));
  assert.ok(!choose([ids[0]]).includes(ids[0]));
  assert.ok(choose([]).every(id => !id.startsWith("n")));
});

test("抜粋は承認済みの返事の連続した原文だけを使う", async () => {
  const { samples } = await import("../js/watch.mjs");
  const text = "あ。い。う。え！お。";
  const replies = [{status:"held",text:"保留"}, {status:"live",from:"匿名",text}, ...R("大学生")];
  const pair = samples({id:"1e6a0319",replies});
  assert.equal(pair[0].text,"う。え！");
  assert.equal(pair[0].whole,false);
  assert.equal(pair[1].whole,true);
  assert.deepEqual(pair.map(x=>x.from),["匿名","大学生"]);
  assert.ok(text.includes(pair[0].text));
});
