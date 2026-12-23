// 12-23 の質の見直し（core/projects/toi-corner/specs/ux-quality-20261223.md）で決めた数を守る。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const html = (await readFile(new URL('../index.html', import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
const pick = name => { const i = html.indexOf(`\nfunction ${name}(`), j = html.indexOf('\n}', i); assert.ok(i > 0 && j > i, name); return html.slice(i, j + 2); };
const waitingFirst = new Function(pick('waitingFirst') + '\nreturn waitingFirst;')();
const card = (id, replies, hasAsker = false) => ({ id, hasAsker, replies: Array.from({ length: replies }, () => ({ status: 'live' })) });
const shuffle = (a, seed) => { const out = a.slice(); let x = seed + 1; for (let i = out.length - 1; i > 0; i--) { x = (x * 48271) % 2147483647; const j = x % (i + 1); [out[i], out[j]] = [out[j], out[i]]; } return out; };
const waits = list => list.slice(0, 3).filter(c => !c.replies.length).length;

test('大人の3問: 返事の無い問いが3つ以上あれば、並びとくじがどうでも、2つ以上は返事を待っている問い', () => {
  const done = Array.from({ length: 40 }, (_, i) => card('d' + i, 1 + i % 3)), wait = ['a', 'b', 'c'].map(id => card(id, 0));
  const mixed = done.slice(); mixed.splice(5, 0, wait[0]); mixed.splice(20, 0, wait[1]); mixed.splice(39, 0, wait[2]);
  for (const cards of [[...wait, ...done], [...done, ...wait], mixed]) for (let seed = 0; seed < 200; seed++) {
    const order = shuffle(cards, seed), shown = waitingFirst(order);
    assert.equal(shown.length, 3); assert.ok(waits(shown) >= 2, 'seed ' + seed);
    // 返事のある問いに書きかけがいくつあっても守る。書きかけは消さずに残す
    const pinned = done.slice(0, 2), withDraft = waitingFirst([...pinned, ...order.filter(c => !pinned.includes(c))], pinned);
    assert.ok(waits(withDraft) >= 2 && pinned.every(c => withDraft.includes(c)));
  }
});

test('大人の3問: 中高生が書いて待っている問いが先。引き直したら別の問い。少ないときも落ちない', () => {
  const cards = [card('loan1', 0), card('loan2', 0), card('kid1', 0, true), card('kid2', 0, true), card('kid3', 0, true), card('kid4', 0, true), card('d', 1)];
  assert.ok(waitingFirst(cards).slice(0, 2).every(c => c.hasAsker));
  assert.deepEqual(waitingFirst(cards, [], ['kid1', 'kid2']).slice(0, 2).map(c => c.id), ['kid3', 'kid4']);
  assert.deepEqual(waitingFirst([]), []);
  assert.equal(waitingFirst([card('d', 1)]).length, 1);
});

const executable = [process.env.TOI_TEST_BROWSER,
  path.join(process.env['ProgramFiles(x86)'] || '', 'Microsoft/Edge/Application/msedge.exe'),
  path.join(process.env.ProgramFiles || '', 'Google/Chrome/Application/chrome.exe'),
  '/usr/bin/chromium', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(file => file && existsSync(file));

// ブラウザの中で動かす
async function walk() {
  const frame = document.querySelector('iframe'), doc = frame.contentDocument, get = s => doc.querySelector(s);
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const until = async (f, message) => { for (let i = 0; i < 200; i++) { if (f()) return; await new Promise(r => setTimeout(r, 25)); } throw new Error(message); };
  const fill = (s, v) => { const el = get(s); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
  await until(() => get('.offline [data-act=reload]'), '読みこめないとき、その場に読み直すボタン');
  check(get('[data-feel=moyamoya]'), '読みこめなくても書き始められる');
  await fetch('/__up');
  get('[data-act=reload]').click();
  await until(() => !get('.offline') && get('.teen-opening'), '1押しで読み直せて、知らせが消える');
  get('[data-feel=moyamoya]').click();
  get('[data-act=tnext]').click();
  const warn = get('#stepWarn'), input = get('[data-part="0"]');
  check(!warn.hidden && warn.textContent && doc.activeElement === input && !get('.toast'), '空のまま進んだら、すぐ下に理由・入力がそこへ');
  { const box = input.closest('.builder').getBoundingClientRect(), gap = warn.getBoundingClientRect().top - box.bottom; check(gap >= 0 && gap < 24, '理由は、直す欄の箱のすぐ下 ' + gap); }
  fill('[data-part="0"]', 'みんなと同じに');
  check(warn.hidden && !input.hasAttribute('aria-invalid'), '直しはじめたら下がる');
  check(get('.ft-n').textContent === '1 / 3' && get('.flowtop [data-act=tback]') && get('.flowtop [data-act=quit]'), 'いまどこ・もどる・やめる');
  get('[data-act=tnext]').click();
  check(get('.ft-n').textContent === '2 / 3' && get('.flowtop [data-act=tback]'), '同じ所に、もどる');
  get('[data-start]').click();
  check(get('.ft-n').textContent === '3 / 3', '3つめ');
  check([...get('#app').querySelectorAll('p')].some(p => p.textContent.includes('運営も読む') && !p.closest('details')), '投稿する所に、運営も読むことをたたまずに出す');
  const text = get('#sendQ').value;
  get('#doSend').click();   // 1回目: 届く前に切れる
  await until(() => get('#sendWarn') && !get('#sendWarn').hidden && !get('#doSend').disabled, '届かなかった');
  check(get('#sendQ').value === text, '書いた字は残る');
  get('#doSend').click();   // 2回目: 届いたのに返事が失われ、確かめる通信も切れる
  await until(() => get('#sendWarn') && !get('#sendWarn').hidden && !get('#doSend').disabled, '確かめられなかった');
  await fetch('/__up');
  get('#doSend').click();   // 3回目: もう届いていると分かる
  await until(() => get('#endTitle'), '送り直せる');
  check(get('.endcard').textContent.includes(text), '終わりの画面');
}

test('画面: つながらない → その場で読み直す。投稿が途中で切れても、字は残り、2件にならない', { skip: !executable && 'Chrome / Edge が見つからない', timeout: 45000 }, async t => {
  const web = new URL('../', import.meta.url); let down = true, asks = 0; const mine = [];
  const files = { '/': 'index.html', '/watch.css': 'watch.css', ...Object.fromEntries(['counts', 'reads', 'experiments', 'watch', 'watch-art'].map(n => [`/js/${n}.mjs`, `js/${n}.mjs`])) };
  const server = http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost'); const send = (type, body) => { res.setHeader('Content-Type', type + '; charset=utf-8'); res.end(body); };
    if (pathname === '/walk') return send('text/html', `<!doctype html><meta charset="utf-8"><iframe width="390" height="844" src="/"></iframe><pre id="result"></pre><script>window.onload=async()=>{try{await (${walk})();result.textContent="WALK_OK"}catch(e){result.textContent=e.stack}}</script>`);
    if (files[pathname]) return send(pathname === '/' ? 'text/html' : pathname.endsWith('.css') ? 'text/css' : 'text/javascript', await readFile(new URL(files[pathname], web)));
    if (pathname === '/js/config.js') return send('text/javascript', 'export const SUPABASE_URL=location.origin, SUPABASE_ANON_KEY="local";');
    if (pathname === '/__up') { down = false; return send('text/plain', 'ok'); }
    if (pathname.startsWith('/rest/v1/rpc/')) {
      let data = ''; for await (const part of req) data += part; const name = pathname.split('/').at(-1);
      if (name === 'next_ask') { asks++; if (asks === 2) { down = true; } if (asks > 1) mine.unshift({ id: 'm' + asks, body: JSON.parse(data).p_body, feel: 'moyamoya', status: 'pending', answers: [] }); if (asks < 3) return res.writeHead(503).end(); return send('application/json', JSON.stringify({ ok: true })); }
      if (down) return res.writeHead(503).end();
      const values = { next_questions: [{ id: 'q', body: '好きなことを仕事にするのは、だめなの？', answers: [{ id: 'r', role: 'Miacis のスタッフ', body: '今も迷う日がある。' }] }], next_mine: { questions: mine, replies: [], thanks: [] }, next_experiments_on: [] };
      return send('application/json', JSON.stringify(values[name] ?? null));
    }
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close());
  const profile = await mkdtemp(path.join(tmpdir(), 'toi-quality-test-'));
  t.after(async () => { assert.equal(path.dirname(path.resolve(profile)), path.resolve(tmpdir())); await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); });
  const { stdout } = await promisify(execFile)(executable, ['--headless', '--disable-gpu', '--no-first-run',
    ...(process.env.TOI_TEST_ISOLATED === '1' ? ['--no-sandbox', '--disable-dev-shm-usage', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--in-process-gpu']),
    '--disable-background-networking', '--force-prefers-reduced-motion', '--virtual-time-budget=20000', '--dump-dom', '--user-data-dir=' + profile, `http://127.0.0.1:${server.address().port}/walk`], { timeout: 35000, windowsHide: true });
  assert.equal(stdout.match(/<pre id="result">([\s\S]*?)<\/pre>/)?.[1], 'WALK_OK');
  assert.equal(mine.length, 1, '載るのは1件だけ');
});
