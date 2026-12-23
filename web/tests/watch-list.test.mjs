// みんなの問いを「リストで見る」（12-23）。1問ずつの見方と行き来でき、読んだら同じ行に戻る。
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

// ブラウザの中で動かす
async function walk() {
  const frame = document.querySelector('iframe'), doc = frame.contentDocument, get = s => doc.querySelector(s), all = s => [...doc.querySelectorAll(s)];
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const until = async (f, message) => { for (let i = 0; i < 200; i++) { if (f()) return; await new Promise(r => setTimeout(r, 25)); } throw new Error(message); };
  const oneLine = el => { const r = doc.createRange(); r.selectNodeContents(el); return new Set([...r.getClientRects()].filter(x => x.width && x.height < 24).map(x => Math.round(x.top / 8))).size <= 1; };
  const layout = where => { check(all('.w-top button').every(oneLine) && (!get('.w-top span') || get('.w-top span').getBoundingClientRect().height < 40), where + ': 上の帯は折れない'); check(doc.documentElement.scrollWidth <= frame.clientWidth, where + ': 横にはみ出さない'); check(all('#watch button').every(b => { const r = b.getBoundingClientRect(); return r.height >= 43.5 && r.width >= 43.5; }), where + ': 押す所は44px'); };
  await until(() => get('.teen-opening'), '読みこみ');
  get('.teen-opening').click();
  await until(() => get('.wcard'), '1問ずつから始まる');
  const first = get('.wcard').dataset.wid;
  get('[data-act=twNext]').click();
  const second = get('.wcard').dataset.wid;
  get('[data-act=twPrev]').click();
  layout('1問ずつ');
  get('.w-top [data-act=twList]').click();
  check(all('.wl-row').length === 20 && !get('.wcard'), '最初は20問');
  check(all('.wl-row small').slice(0, 5).every(x => x.textContent.startsWith('返事 ')) && all('.wl-row small')[5].textContent === '返事はまだ', '返事のある問いが先');
  check(get('.wl-row .t').textContent === '返事のある問い0', '問いは切らずに出す');
  layout('リスト');
  get('[data-act=twListMore]').click();
  check(all('.wl-row').length === 40 && doc.activeElement === all('.wl-row')[20], 'もっと見るで、続きの1問めへ');
  get('[data-act=twListMore]').click();
  check(all('.wl-row').length === 45 && !get('[data-act=twListMore]'), '最後まで出したら、もっと見るは消える');
  const row = all('.wl-row')[30], id = row.dataset.next, y = () => get(`[data-next="${id}"]`).getBoundingClientRect();
  row.click();
  check(get('.reading') && get('#tbq-' + id), '押すと、その問いを読む');
  get('.w-top [data-act=tbClose]').click();
  check(all('.wl-row').length === 45 && doc.activeElement === get(`[data-next="${id}"]`) && y().top >= 0 && y().bottom <= frame.clientHeight, 'もどると、同じ行に戻る');
  // 1問ずつの7問に入っている問いをリストから読んでも、1問ずつの位置は動かない
  get(`.wl-row[data-next="${second}"]`).click(); get('.w-top [data-act=tbClose]').click();
  get('[data-wgenre="恋・好き"]').click();
  check(all('.wl-row').length === 9 && get('[data-wgenre="恋・好き"]').getAttribute('aria-pressed') === 'true', 'ジャンルで絞る');
  get('[data-act=twCards]').click();
  check(get('.wcard').dataset.wid === first, '1問ずつに戻ると、見ていた問い');
  // ひと区切りの画面からも、リストへ行ける
  for (let i = 0; i < 7; i++) get('[data-act=twNext]').click();
  check(get('.wend [data-act=twList]').textContent === 'リストで見る', 'ひと区切りにも、リストの入口');
  layout('ひと区切り');
  get('.wend [data-act=twList]').click();
  check(get('.wl-row'), '区切りからリストへ');
  get('[data-act=twCards]').click();
  check(get('.wcard').dataset.wid === first, '区切りから来たら、最初の1問へ');
  get('[data-act=twList]').click();
  check(get('#watch .w-support') && get('#watch .whelp'), 'リストにも相談先');
  get('#watch [data-wend]').click();
  check(!get('#watch'), 'きょうはここまで');
}

for (const width of [390, 320]) test(`画面: みんなの問いをリストで見る（${width}px）`, { skip: !executable && 'Chrome / Edge が見つからない', timeout: 45000 }, async t => {
  const web = new URL('../', import.meta.url), genres = ['生き方', '人との関係', '学校・勉強', '恋・好き', '日常のモヤモヤ'];
  const questions = [...Array.from({ length: 40 }, (_, i) => ({ id: 'n' + i, body: 'まだ返事の無い、すこし長めの問い' + i, theme_label: genres[i % 5], answers: [] })),
    ...Array.from({ length: 5 }, (_, i) => ({ id: 'a' + i, body: '返事のある問い' + i, theme_label: genres[i], answers: [{ id: 'r' + i, role: 'スタッフ', body: 'わたしは、こう思う。' }] }))];
  const files = { '/': 'index.html', '/watch.css': 'watch.css', ...Object.fromEntries(['counts', 'reads', 'experiments', 'watch', 'watch-art'].map(n => [`/js/${n}.mjs`, `js/${n}.mjs`])) };
  const server = http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost'); const send = (type, body) => { res.setHeader('Content-Type', type + '; charset=utf-8'); res.end(body); };
    if (pathname === '/walk') return send('text/html', `<!doctype html><meta charset="utf-8"><iframe width="${width}" height="700" style="border:0" src="/"></iframe><pre id="result"></pre><script>window.onload=async()=>{try{await (${walk})();result.textContent="WALK_OK"}catch(e){result.textContent=e.stack}}</script>`);
    if (files[pathname]) return send(pathname === '/' ? 'text/html' : pathname.endsWith('.css') ? 'text/css' : 'text/javascript', await readFile(new URL(files[pathname], web)));
    if (pathname === '/js/config.js') return send('text/javascript', 'export const SUPABASE_URL=location.origin, SUPABASE_ANON_KEY="local";');
    if (pathname.startsWith('/rest/v1/rpc/')) {
      const values = { next_questions: questions, next_mine: { questions: [], replies: [], thanks: [] }, next_experiments_on: [] };
      return send('application/json', JSON.stringify(values[pathname.split('/').at(-1)] ?? null));
    }
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close());
  const profile = await mkdtemp(path.join(tmpdir(), 'toi-list-test-'));
  t.after(async () => { assert.equal(path.dirname(path.resolve(profile)), path.resolve(tmpdir())); await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); });
  const { stdout } = await promisify(execFile)(executable, ['--headless', '--disable-gpu', '--no-first-run',
    ...(process.env.TOI_TEST_ISOLATED === '1' ? ['--no-sandbox', '--disable-dev-shm-usage', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--in-process-gpu']),
    '--disable-background-networking', '--force-prefers-reduced-motion', '--virtual-time-budget=20000', '--dump-dom', '--user-data-dir=' + profile, `http://127.0.0.1:${server.address().port}/walk`], { timeout: 35000, windowsHide: true });
  assert.equal(stdout.match(/<pre id="result">([\s\S]*?)<\/pre>/)?.[1], 'WALK_OK');
});
