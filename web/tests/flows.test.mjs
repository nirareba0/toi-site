// だれに、どの導線が要るか（AIOS core/projects/toi-corner/specs/user-flows-20261223.md の表）。行ごとに1つ確かめる。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const executable = [process.env.TOI_TEST_BROWSER,
  path.join(process.env['ProgramFiles(x86)'] || '', 'Microsoft/Edge/Application/msedge.exe'),
  path.join(process.env.ProgramFiles || '', 'Google/Chrome/Application/chrome.exe'),
  '/usr/bin/chromium', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(file => file && existsSync(file));

// ブラウザの中で動かす。行ごとに端末を作り直し、落ちても次の行へ進む
async function walk(width) {
  const KEY = 'nandepost-next-v1', out = {}; let frame, doc;
  const get = s => doc.querySelector(s), all = s => [...doc.querySelectorAll(s)], text = s => get(s)?.textContent || '';
  const seen = el => !!el && !el.disabled && el.getBoundingClientRect().height > 0;
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const until = async (f, message) => { for (let i = 0; i < 120; i++) { try { if (f()) return; } catch { /* 読みこみ中 */ } await new Promise(r => setTimeout(r, 25)); } throw new Error(message); };
  const click = s => { const el = get(s); check(seen(el), '押せない ' + s); el.click(); };
  const fill = (s, v) => { const el = get(s); check(el, '欄が無い ' + s); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
  const button = (label, root = '#app') => all(root + ' button').find(b => seen(b) && b.textContent.includes(label));
  const press = (label, root) => { const b = button(label, root); check(b, '「' + label + '」が無い'); b.click(); };
  const open = async (hash, state) => {
    localStorage.clear();
    if (state) localStorage.setItem(KEY, JSON.stringify({ entry: 'teen', teenTab: 'home', adultTab: 'today', adultIdx: 0, teenNotes: [], adultMemos: [], teenStamps: [], adultStamps: [], lastWrite: {}, metrics: { teenFirst: true, adultFirst: false, src: '', log: [] }, listDefault: true, adultMode: 'list',
      tf: { step: 1, feel: null, direct: false, before: 0, tpl: 0, parts: [], free: false, q: '', ans: '', after: 0 }, ...state }));
    frame?.remove(); frame = document.createElement('iframe'); frame.width = width; frame.height = 760; frame.style.border = 0; frame.src = '/' + hash; document.body.append(frame);
    await until(() => { doc = frame.contentDocument; return get('#app')?.children.length && (get('.teen-opening') || get('.qpick') || get('.reading') || get('.wcard') || get('[data-think]') || get('[data-part]') || get('#tQ') || get('.note-item') || text('#app').includes('考え終わりました')); }, '開かない ' + hash);
    await new Promise(r => setTimeout(r, 120));
  };
  const fits = where => { check(doc.documentElement.scrollWidth <= frame.clientWidth, where + ': 横にはみ出す'); };
  const row = async (id, f) => { try { await f(); fits(id); out[id] = 'ok'; } catch (e) { out[id] = e.message; } await new Promise(r => setTimeout(r, 200)); };   // 履歴の「戻る」が済んでから、次の端末を作る
  const adult = { entry: 'adult', metrics: { teenFirst: false, adultFirst: true, src: '', log: [] }, adultFirst: true };
  const NOTE = { id: 'n1', ts: Date.now() - 2 * 864e5, feel: 'moyamoya', before: 0, after: 0, q: 'なんで夜は長く感じるんだろう', ans: '静かだから', own: '', sent: false, flag: false };
  const toCard = id => { for (let i = 0; i < 9 && get('.wcard') && get('.wcard').dataset.wid !== id; i++) get('[data-act=twNext]').click(); check(get('.wcard')?.dataset.wid === id, '札 ' + id + ' に着かない'); };
  const think = () => { const b = [...all('.wcard [data-tbown]'), ...all('.reading [data-tbown]')].find(seen); check(b, '「考えてみる」が無い'); b.click(); };

  await row('W3 #ask はいつも書く画面', async () => { await open('#ask', adult); check(get('[data-feel]') || get('[data-part]') || get('#tQ'), '書く画面ではない'); });
  await row('W4 しまった問いを、あとで投稿する', async () => { await open('', { teenNotes: [NOTE] }); press('投稿する', '#noteSec'); check(get('#sendQ')?.value === NOTE.q && seen(get('#doSend')), '前の文が入っていない'); click('#doSend'); await until(() => text('#endTitle').includes('ポストに入れた'), '投稿し終えた画面に出ない'); click('[data-act=endHome]'); check(all('.note-item').length === 1 && !button('投稿する', '#noteSec'), 'ノートが2つになる・もう一度投稿できてしまう'); });
  await row('W5 載らなかった問いを直して出す', async () => { await open('?held=1', {}); press('直して出す', '.mine-top'); check(get('#sendQ')?.value === '載らなかった問い' && seen(get('#doSend')), '前の文が入っていない'); fill('#sendQ', '言葉を直した問い'); click('#doSend'); await until(() => text('#endTitle').includes('ポストに入れた'), '投稿し終えた画面に出ない'); click('[data-act=endHome]'); check(!text('.mine-top').includes('載らなかった問い'), '直した前の問いが残る'); });
  await row('W6 返事を読んで、また問う', async () => { await open('?replied=1', {}); click('.env'); press('「なんで？」を書く', '#layer'); check((get('#tQ') || get('[data-part]')) && !get('#layer').innerHTML, '書く画面へ進まない'); });
  await row('R3 リンクの問いを、そのまま読む', async () => { await open('#question/a0', null); check(get('.reading') && text('.reading').includes('わたしは、こう思う。'), '読む画面ではない'); });
  await row('R3 応える側の端末は、返事の無い問いなら応える画面', async () => { await open('#question/n0', adult); check(seen(get('[data-think]')) && text('#app').includes('まだ返事の無い問い0'), '応える画面ではない'); });
  await row('R4 札から、1押しで考える', async () => { await open('#read', {}); await until(() => get('.wcard'), '札'); const last = get('#bnav').getBoundingClientRect(); check(frame.width !== '390' || last.bottom <= 844, '1画面に収まる ' + last.bottom); think(); check(get('#layer #ownText'), '考える欄が開かない'); });
  await row('R4 読む画面のどこからでも、1押しで考える', async () => { await open('#question/a0', null); const b = button('考えてみる', '#app .reading'); check(b, '「考えてみる」が無い'); for (const y of [0, 300, 99999]) { frame.contentWindow.scrollTo(0, y); const r = b.getBoundingClientRect(); check(r.top >= 0 && r.bottom <= frame.clientHeight, '見えていない ' + y); } });
  await row('R5 考えたことを、残す・問いにする・返事にする', async () => { await open('#question/n0', null); think(); check(seen(get('#layer [data-ask-source]')) && button('返事を書く', '#layer'), '感想を書かなくても、問いや返事へ進める'); fill('#ownText', '自分も迷う'); check(seen(get('#saveOwn')) && seen(get('#layer [data-ask-source]')) && button('返事を書く', '#layer'), '出口が足りない'); });
  await row('R5 閉じても、書きかけが残る', async () => { await open('#question/a0', null); think(); fill('#ownText', '途中まで'); click('#layer [data-act=sheetClose]'); think(); check(get('#ownText').value === '途中まで', '消えた'); });
  await row('R6 残した考えから、元の問いへ', async () => { await open('#question/a0', null); think(); fill('#ownText', '自分も迷う'); click('#saveOwn'); click('#bnav [data-tab=home]'); press('この問いをひらく', '#noteSec'); check(text('.reading .wq').includes('返事のある問い0'), '元の問いではない'); });
  await row('R7 書くのをやめて、読んでいた問いへ', async () => { await open('#question/a0', null); think(); fill('#ownText', '自分も迷う'); click('#layer [data-ask-source]'); check(get('#tQ'), '書く画面'); click('[data-act=quit]'); get('#dropYes')?.click(); check(text('.reading .wq').includes('返事のある問い0'), '元の問いに戻らない'); });
  await row('R8 スマホの「戻る」で、読む画面から外へ出ない', async () => { await open('#read', {}); await until(() => get('.wcard'), '札'); click('#bnav [data-tab=home]'); click('.teen-opening'); click('.w-read'); await new Promise(r => setTimeout(r, 150)); frame.contentWindow.history.back(); await until(() => get('.wcard') && !get('.reading'), '読む画面 → 札'); await new Promise(r => setTimeout(r, 150)); frame.contentWindow.history.back(); await until(() => get('#noteSec'), '札 → ノート'); });
  await row('A2 読んでいた問いに返事を書き、戻る', async () => { await open('#question/n0', null); think(); fill('#ownText', '自分も迷う'); press('返事を書く', '#layer'); check(text('#app').includes('まだ返事の無い問い0') && seen(get('[data-think]')), 'その問いの応える画面ではない'); get('[data-think]:not([data-direct])').click(); check(get('#m1').value === '自分も迷う', '書いた考えを持ってこない'); click('#closeSheet'); press('読んでいた問いへ', '#app'); check(text('.reading .wq').includes('まだ返事の無い問い0'), '戻れない'); });
  await row('A4 メモを、あとで返事にする', async () => { await open('', { ...adult, adultTab: 'note', adultMemos: [{ qid: 'n0', q: 'まだ返事の無い問い0', text: 'わたしも迷った' }] }).catch(() => {}); press('返事を書く', '#app'); check(get('#replyText') || get('#m1'), '返事の欄が開かない'); check((get('#replyText') || get('#m1')).value.includes('わたしも迷った') || text('#layer').includes('わたしも迷った'), 'メモが無い'); });
  await row('A5 載った返事を見る（知らせから）', async () => { await open('?answered=1#question/a1', adult); check(get('.reading') && text('.reading').includes('わたしの返事'), 'その問いが開かない'); click('.reading [data-act=readDone], .reading [data-act=twClose]'); check(get('#bnav [data-tab=today]'), '閉じたら応える側へ戻る'); });
  await row('A5 載った返事を見る（ノートから）', async () => { await open('?answered=1', { ...adult, adultTab: 'note' }).catch(() => {}); press('載ったところを見る', '#app'); check(text('.reading').includes('わたしの返事'), 'その問いが開かない'); });
  await row('A7 応え終えたら、次の行き先', async () => { await open('?none=1', adult); press('みんなの問いを見る', '#app'); check(get('#watch'), '見る欄ではない'); });
  return out;
}

const ROWS = 18;
for (const width of [390, 320]) test(`導線: 書きたい人・読みたい人・応えたい人（${width}px）`, { skip: !executable && 'Chrome / Edge が見つからない', timeout: 60000 }, async t => {
  const web = new URL('../', import.meta.url);
  const files = { '/': 'index.html', '/watch.css': 'watch.css', ...Object.fromEntries(['counts', 'reads', 'experiments', 'watch', 'watch-art'].map(n => [`/js/${n}.mjs`, `js/${n}.mjs`])) };
  const live = (id, body, answers = []) => ({ id, body, feel: 'moyamoya', theme_label: '生き方', answers });
  const server = http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost'), page = new URL(req.headers.referer || 'http://localhost/').searchParams;
    const send = (type, body) => { res.setHeader('Content-Type', type + '; charset=utf-8'); res.end(body); };
    if (pathname === '/walk') return send('text/html', `<!doctype html><meta charset="utf-8"><body><script>window.onload=async()=>{const p=document.createElement("pre");p.id="result";try{p.textContent=JSON.stringify(await (${walk})(${width}))}catch(e){p.textContent=JSON.stringify({walk:e.stack})}document.body.append(p)}</script>`);
    if (files[pathname]) return send(pathname === '/' ? 'text/html' : pathname.endsWith('.css') ? 'text/css' : 'text/javascript', await readFile(new URL(files[pathname], web)));
    if (pathname === '/js/config.js') return send('text/javascript', 'export const SUPABASE_URL=location.origin, SUPABASE_ANON_KEY="local";');
    if (pathname.startsWith('/rest/v1/rpc/')) {
      const reply = i => ({ id: 'r' + i, role: 'スタッフ', body: 'わたしは、こう思う。' }), own = { id: 'mine1', role: '地域の大人', body: 'わたしの返事' };
      const questions = page.has('none') ? [] : [0, 1, 2].map(i => live('a' + i, '返事のある問い' + i, page.has('answered') && i === 1 ? [reply(i), own] : [reply(i)])).concat([0, 1, 2, 3].map(i => live('n' + i, 'まだ返事の無い問い' + i)));
      const mine = { questions: page.has('held') ? [{ id: 'h1', body: '載らなかった問い', feel: 'moyamoya', status: 'held', reason: 'contact', answers: [] }] : page.has('replied') ? [{ id: 'm1', body: '自分の問い', feel: 'moyamoya', status: 'live', answers: [reply(9)] }] : [],
        replies: page.has('answered') ? [{ id: 'mine1', question_id: 'a1', question_body: '返事のある問い1', body: 'わたしの返事', status: 'live' }] : [], thanks: [] };
      return send('application/json', JSON.stringify({ next_questions: questions, next_mine: mine, next_ask: { ok: true }, next_experiments_on: [] }[pathname.split('/').at(-1)] ?? null));
    }
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close());
  const profile = await mkdtemp(path.join(tmpdir(), 'toi-flows-test-'));
  t.after(async () => { assert.equal(path.dirname(path.resolve(profile)), path.resolve(tmpdir())); await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); });
  const { stdout } = await promisify(execFile)(executable, ['--headless', '--disable-gpu', '--no-first-run',
    ...(process.env.TOI_TEST_ISOLATED === '1' ? ['--no-sandbox', '--disable-dev-shm-usage', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--in-process-gpu']),
    '--disable-background-networking', '--force-prefers-reduced-motion', '--virtual-time-budget=60000', '--dump-dom', '--user-data-dir=' + profile, `http://127.0.0.1:${server.address().port}/walk`], { timeout: 50000, windowsHide: true, maxBuffer: 1 << 26 });
  const result = JSON.parse((stdout.match(/<pre id="result">([\s\S]*?)<\/pre>/)?.[1] || '{"walk":"結果が無い"}').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&'));
  assert.deepEqual(Object.entries(result).filter(([, v]) => v !== 'ok'), []);
  assert.equal(Object.keys(result).length, ROWS);
});
