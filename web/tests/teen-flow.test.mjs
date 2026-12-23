// 実際の index.html を 390 × 844 の iframe で操作する。ブラウザ以外の追加依存はない。
// Chrome / Edge の場所が自動で見つからない環境では TOI_TEST_BROWSER で指定する。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const executable = [
  process.env.TOI_TEST_BROWSER,
  path.join(process.env['ProgramFiles(x86)'] || '', 'Microsoft/Edge/Application/msedge.exe'),
  path.join(process.env.ProgramFiles || '', 'Google/Chrome/Application/chrome.exe'),
  '/usr/bin/chromium', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(file => file && existsSync(file));
const question = '好きなことを仕事にするのは、だめなの？';
const reply = '好きな仕事でも、今も迷う日がある。';

// この関数はブラウザで実行する。画面にあるボタンと入力欄だけを使う。
async function walk(question, reply) {
  const frame = document.querySelector('iframe');
  let doc = frame.contentDocument;
  const get = selector => doc.querySelector(selector);
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const click = selector => {
    const el = get(selector);
    check(el && el.getBoundingClientRect().height && !el.disabled, '押せない ' + selector);
    el.click();
  };
  const fill = (selector, value) => {
    const el = get(selector);
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  // 1問を読むページを、見る欄を通らずに開く（終わりの画面からの入口は「みんなの問いを見る」1つにした。その行き先は watch のテストで見る）
  const openRead = id => { const b = doc.createElement('button'); b.dataset.next = id; b.dataset.nkind = 'teen'; get('#app').append(b); b.click(); };
  const shown = list => [...list].filter(el => el.getBoundingClientRect().height);
  for (let i = 0; i < 100 && !get('.teen-opening'); i++) await pause(25);
  const layout = () => {
    check(doc.documentElement.scrollWidth <= frame.clientWidth, '横にはみ出した');
    for (const el of doc.querySelectorAll('button,summary,a,textarea,input')) {
      const box = el.getBoundingClientRect();
      if (box.height) check(box.width >= 44 && box.height >= 44, '44px未満 ' + el.textContent);
    }
  };
  layout();
  check(get('#roleSlot [data-role=adult]') && !get('.role-seg'), '入口から応える側にも行ける');
  check(get('.teen-opening strong').textContent === question, '人の返事がある問いを先に');
  check(get('.teen-opening').getBoundingClientRect().bottom < get('.feels').getBoundingClientRect().top, '問いを最初に');
  click('[data-feel=moyamoya]');
  check(get("[data-part]") && !get(".scale") && !get("#tWhat"), "気持ちからそのまま問いへ");
  fill('[data-part="0"]', 'みんなと同じに');
  click('[data-act=tnext]');
  layout();
  fill('#tAns', '消えたい');
  check(get('#crisisSlot .crisis') && !get('[data-start]').disabled, '途中の言葉でも相談先と迷ったまま進む道を残す');
  fill('#tAns', '自分の答え');
  check(!get('[data-start]').disabled && get('[data-start]').getBoundingClientRect().height === get('#ansNext').getBoundingClientRect().height, '入力してもまだわからないを選べる');
  click('[data-start]');
  check(get('#sendQ') && get('#app').textContent.includes('自分の答え') && !get('.scale'), '書いた言葉を残し、強さを聞き直さない');
  click('[data-act=tback]');
  check(get('#tAns').value === '自分の答え', '途中の答えは消えない');
  fill('#tAns', '');
  click('[data-start]');
  check(get('#sendQ') && get('#app').textContent.includes('まだわからない'), '空欄でも進める');
  // 問いができた1枚: 間の1枚なしで、そのまま投稿できる。問いの文はここで直せて、名前・学校を消す確かめがすぐ下。次の一歩は「投稿する・ノートにしまう」の2つ（同じ大きさ）
  check(get('#sendQ').value.includes('みんなと同じに') && get('#sendNote').textContent.includes('名前・学校'), 'できた問いを、その場で直せる');
  const result = shown(doc.querySelectorAll('.post2 > button'));
  check(result.map(el => el.id || el.dataset.fin).join() === 'doSend,keep' && !get('[data-act=fixq]'), '問いができた1枚の次の一歩は2つ');
  check(Math.abs(result[0].getBoundingClientRect().width - result[1].getBoundingClientRect().width) < 2, '投稿しない道も同じ大きさ');
  check(get('#flowSoft').compareDocumentPosition(get('.post2')) & Node.DOCUMENT_POSITION_PRECEDING, 'もやもやでは話せるところは下のまま');
  check(result[1].getBoundingClientRect().bottom <= frame.clientHeight, '2つとも最初の1画面に入る');
  layout();
  click('[data-fin=keep]');
  check(get('.end-reading .other').textContent.includes(reply), '書いたその場で人の返事');
  check(!get('#app').innerText.includes('確認中の返事'), '未承認の返事を出さない');
  check(!get('#app').textContent.includes('切手'), '書いた日のごほうび');
  layout();
  // 終わりの画面から、同じ問いの全文へ（見る欄は、札で見せた問いから始まる）
  check(shown(doc.querySelectorAll('.endcard .btn-primary, .end-doors .btn, .end-reading .btn')).length===2, '終わりの画面の次の一歩は2つまで');
  const shownQ = get('.end-reading h3').textContent, shownId = get('.end-doors [data-act=twatch]').dataset.wfirst;
  click('.end-doors [data-act=twatch]');
  check(get('.wcard .wq').textContent.replace(/\s/g, '') === shownQ.replace(/\s/g, ''), '「みんなの問いを見る」は、札で見せた問いから始まる');
  click('#bnav [data-tab=home]');
  openRead(shownId);
  check(get('.others').textContent.includes(reply), '同じ問いの返事');
  // いまどこにいるか: 人の問いを読んでいる間は、下の「みんなの問い」が光る。下の欄は、つらいときの案内と運営の入口を残し、上の切り替えと二重の文字リンクは置かない
  const lit = () => [...doc.querySelectorAll('#bnav [aria-current=page]')].map(el => el.textContent.trim()).join();
  check(lit() === 'みんなの問い', '読んでいる間の下のナビ ' + lit());
  check(get('footer').textContent.includes('つらいとき') && get('footer').textContent.includes('0120-0-78310') && get('footer a[href="#staff"]') && !get('footer [data-role]'), '下の欄');
  check(get('footer details').textContent.includes('AI が確かめてから載ります'), '載るまでの決まりは、たたんで残す');
  // 読んだその場に、たたまれていない書く口が1つ（問いの名前つき）。次の一歩は「書く・次の問い」の2つまでで、同じ並びに「きょうはここまで」
  const steps = shown(doc.querySelectorAll('.tbq > button'));
  check(steps.length === 3 && steps[0].matches('[data-tbown]') && steps[1].matches('[data-next]') && steps[2].matches('[data-act=readDone]'), '読んだ所の次の一歩は2つまで');
  check(!get('.tbq details') && steps[0].textContent.includes(question.slice(0, 6)), '書く口はたたまず、問いの名前つき');
  click('.tbq [data-tbown]');
  check(get('#layer .quote').textContent.includes(question), '書く欄に読んだ問いの1文');
  check(get('#saveOwn').disabled, '空のままノートに残さない');
  check(shown(doc.querySelectorAll('#layer .inner > .sec > .btn')).length === 2, '大きい口は2つ（ノートに残す・自分の問い）');
  layout();
  const longThought = 'あ'.repeat(80) + '消えたい';
  fill('#ownText', longThought);
  click('#layer [data-ask-source]');
  check(get('#ownText')?.value === longThought && !get('#ownLength').hidden && get('#layer .crisis'), '長い感想の末尾と相談先を残し、自分で短くできる');
  fill('#ownText', '好きでも迷うんだ');
  check(shown(doc.querySelectorAll('#layer .inner > .sec > .btn')).length === 2 && !get('#layer [data-toreply]'), '書いたら、口は2つ（ノートに残す・自分の問い）。もう返事を書いた問いには、返事の口を出さない');
  click('#saveOwn');
  click('.tbq [data-tbown]');
  click('#layer [data-ask-source]');
  check(!get('#layer').innerHTML, '書く欄をとじて進む');
  check(get('.quote').textContent.includes(question) && get('#tQ').value === '', '読んだ問いと自分の問いを分ける');
  fill('#tQ', 'なんで夜は長く感じるんだろう');
  click('[data-act=tnext]');
  fill('#tAns', '静かだからかな');
  click('#ansNext');
  // 自分の「なんで？」から来ても、同じ1枚（直せる欄・投稿する・ノートにしまう）
  const cards1 = () => shown(doc.querySelectorAll('#app .crisis')).length;
  check(get('#sendQ').value === 'なんで夜は長く感じるんだろう' && get('#doSend') && !get('[data-act=fixq]'), '問いができた1枚から、そのまま投稿できる');
  fill('#sendQ', '消えたい');
  check(get('#crisisSlot .crisis') && cards1() === 1, '投稿文に相談先（1枚だけ） ' + cards1());
  click('#doSend');
  check(get('.crisis') && !get('#doSend'), '送る前に相談先で止まる');
  click('[data-act=unstop]');
  check(get('#sendQ').value === '消えたい' && cards1() === 1, '言葉を直す所にも相談先（1枚だけ） ' + cards1());
  // 連絡先に見えるもの・短すぎるものは、送らずに、直す欄の下に理由を出す。直しはじめたら理由は下がる
  fill('#sendQ', 'なんで 090-1234-5678 にかけても出ないんだろう');
  const soft = () => shown(doc.querySelectorAll('#app details')).some(el => el.textContent.includes('話せるところ'));
  check(!get('#crisisSlot .crisis') && soft(), '言葉を直したら相談先のカードは下がり、話せるところへの1行が出る（相談先への道が消えない）');
  click('#doSend');
  check(!get('#sendWarn').hidden && get('#sendWarn').textContent.includes('連絡先') && get('#doSend'), '連絡先は、送る前に止まる');
  fill('#sendQ', 'なん');
  check(get('#sendWarn').hidden, '直しはじめたら理由を下げる');
  click('#doSend');
  check(!get('#sendWarn').hidden && get('#sendWarn').textContent.includes('4字'), '短すぎる文も、送る前に止まる');
  fill('#sendQ', 'なんで夜は長く感じるんだろう');
  layout();
  click('[data-fin=keep]');
  click('[data-act=endHome]');
  check(get('#noteSec').textContent.includes('静かだからかな'), '自分の答えをノートに残した');
  check(lit() === 'ノート' && doc.querySelectorAll('#bnav button').length === 3, 'ノートにいる間の下のナビ ' + lit());
  check([...doc.querySelectorAll('.note-item')].some(el => el.textContent.includes(question) && el.textContent.includes('好きでも迷うんだ')), '読んだ問いと感想を一緒に残した');
  click('#bnav [data-act=twatch]');   // 下のナビ「みんなの問い」から見る欄へ
  check(get('#watch') && lit() === 'みんなの問い', '見る欄にいる間の下のナビ ' + lit());
  click('[data-wend]');               // きょうはここまで → ノート
  click('.teen-opening[data-act=twatch]');   // ノートの先頭の札からも、見る欄へ
  layout();
  // 遅れて届いた読みこみで画面が描き直されることがある。札は持ち回らず、そのつど取り直す
  const cards = () => [...doc.querySelectorAll('.wcard:not(.wend)')];
  const checkCard = () => {
    layout();
    check(cards().length === 1, 'いまの問いだけを表示');
    const card = cards()[0];
    check(!get('[data-rr]') && !get('[data-act=twMore]'), '途中に読了率・もう少し見るを出さない');
    const forward = shown(card.querySelectorAll('button:not([data-wend])'));
    check(forward.length === 3 && forward[0].matches('.w-read') && forward[1].matches('.w-think') && forward[2].matches('.watch-next') && (!card.querySelector('.wpeek') || forward[0].textContent.includes('返事を読む')), 'この問いを読むか考えるか（12-23 本人）、次の問いに進むか');
    check(card.querySelector('.whelp').textContent.includes('0120-0-78310'), '札を開かなくても相談先が読める');
    check(card.querySelector('.spread.quiet .landscape') && !card.querySelector('.hook'), '表に無い問いの語は大きくしない');
    check(frame.contentWindow.getComputedStyle(card).animationName === 'none', '動きを止めた環境では札を動かさない');
    check(card.querySelector('[data-wend]').offsetWidth === forward[2].offsetWidth, '終了ボタンも全幅');
    return card.dataset.wid;
  };
  checkCard();
  click('.w-support');
  check(get('#layer .crisis a[href="tel:0120078310"]'), '見るだけでも相談先を開ける');
  click('[data-act=sheetClose]');
  if (cards()[0].dataset.wid !== 'q') click('.watch-next');
  click('.wcard[data-wid="q"] .w-read');
  check(!get('#roleSlot button') && lit() === 'みんなの問い', '読んでいるときは下にだけ現在地');
  check(get('.tbq .others').textContent.includes(reply) && get('.reading .w-bar [data-tbown]') && get('.tbq .t').textContent === question, '1押しで返事と、「考えてみる」');
  click('.w-bar [data-tbown]');
  check(get('#saveOwn').disabled, '書く前は、ノートに残せない');
  check(get('.reading .w-support') && !get('.reading').innerText.includes('確認中の返事'), '読む先にも相談先・未承認は出さない');
  fill('#ownText','消えたい');
  check(get('#crisisSlot .crisis'), '読んだところでの危機語には相談先');
  fill('#ownText', '自分なら途中で考えが変わるかも');
  check(!get('#saveOwn').disabled, '書いたら、ノートに残せる');
  click('#saveOwn');
  check(!get('#layer').innerHTML && get('.reading .t').textContent === question, '残したら同じ問いを読める');
  click('[data-act=tbClose]');
  check(get('#watch'), '読んだ札にもどる');
  if (get('.wprev')) click('.wprev');
  const walked = new Set();
  while (cards().length && walked.size < 7) {
    const id = checkCard();
    check(!walked.has(id), '前の問いにループしない');
    walked.add(id);
    const preview = get('.watch-next .t')?.textContent;
    if (!preview) check(get('.watch-next').textContent.includes('ひと区切り'), '最後の先に架空の問いはない');
    click('.watch-next');
    if (preview) check(get('.wq').textContent === preview, '予告した問いの全文をそのまま表示');
  }
  check(walked.size > 0 && get('.wend') && !get('[data-act=twMore]'), '最大7問で区切り、使い切ったら終了');
  check(get('.wend').textContent.includes('0120-0-78310'), '終わりにも相談先');
  click('[data-wend]');
  check(get('#noteSec'), 'ここまでで終わる');

  // ---- 2回目に開く（同じ端末・新しいタブ。その訪問の覚え sessionStorage は空）----
  const win = frame.contentWindow, KEY = 'nandepost-next-v1';
  const reopen = async (change, ready = '.teen-opening') => {
    const ls = win.localStorage, state = JSON.parse(ls.getItem(KEY)); change(state); ls.setItem(KEY, JSON.stringify(state));
    win.sessionStorage.clear();
    await new Promise(resolve => { frame.addEventListener('load', resolve, { once: true }); win.location.reload(); });
    doc = frame.contentDocument;
    for (let i = 0; i < 100 && !get(ready); i++) await pause(25);
  };
  // 読み切った問い（端末の中の印）は、先頭に出さない
  win.localStorage.setItem('toi.read', JSON.stringify(['q']));
  await reopen(state => { state.rdN = { q: 1 }; });
  check(get('.teen-opening strong').textContent !== question, '2回目の先頭は、まだ読んでいない問い');
  layout();
  // 下のナビ「みんなの問い」から入っても、ノートの先頭の札と同じ問いから始まる（読んだ問いを先頭に出さない）。
  // 返事も古典の言葉も無い、まだ読んでいない問い n を足して確かめる（見る欄の並べ方だけなら、返事のある読んだ問い q が先頭に来る場面）
  await fetch('/__extra?on=1');
  win.localStorage.setItem('toi.read', JSON.stringify(['q', 's']));
  await reopen(state => { state.rdN = { q: 1 }; });
  check(get('.teen-opening').dataset.wfirst === 'n', '読んでいない問いを先頭に ' + get('.teen-opening').dataset.wfirst);
  click('#bnav [data-act=twatch]');
  const order = () => [...doc.querySelectorAll('.wcard[data-wid]')].map(el => el.dataset.wid).join();
  check(order().startsWith('n'), '下のナビから入った見る欄も、同じ問いから ' + order());
  const before = order();
  click('#bnav [data-act=twatch]');
  check(get('#watch') && order() === before, 'もう見る欄にいるときは、並べ直さない');
  const first = cards()[0], firstId = first.dataset.wid, secondId='q';
  check(first.querySelector('.watch-next').textContent.includes('人の返事あり') && get('.watch-next .t').textContent===question, '返事がまだの札から、次に読める人の返事が見える');
  click('.wcard[data-wid="' + firstId + '"] .w-read');
  check(get('.tbq [data-next]').dataset.next === secondId, '開いても、札で予告した次の問いが変わらない');
  click('.tbq [data-next]');
  check(get('.tbq .others').textContent.includes(reply), '予告した人の返事に1押し');
  click('[data-act=tbClose]');
  check(cards()[0].dataset.wid===secondId && get('.wprev'), '読み進めた札の位置にもどる');
  for(let i=0; i<7 && get('.watch-next .t');i++) click('.watch-next');
  click('.w-read');
  check(!get('.tbq [data-next]') && get('.reading [data-wend]'), '最後の問いを開いても前の札へループしない');
  for (let i = 0; i < 100 && !get('.reading .books'); i++) await pause(25);   // 古典の言葉は、問いとは別に届く
  check(get('.reading .books blockquote')?.textContent === 'つれづれなるままに' && get('.reading .books cite').textContent === '徒然草 序段', '返事のない問いでは古典を開いた状態で、原文と出典を読む');
  check(get('.books img').src.endsWith('/faces/kenko.webp') && get('.books b').textContent.includes('AI'), '似顔絵と AI の説明を原文と分ける');
  click('#bnav [data-tab=home]');
  await fetch('/__extra?on=0');
  win.localStorage.setItem('toi.read', JSON.stringify(['q']));
  // 読み切ったあとに返事がふえた問いは、また先に（読み切ったときの返事の数は、端末の中だけ）
  await reopen(state => { state.rdN = { q: 0 }; });
  check(get('.teen-opening strong').textContent === question && get('.teen-opening .go').textContent.includes('新しい返事'), '返事がふえた問いを、また先に');
  check(!('rdN' in JSON.parse(win.localStorage.getItem(KEY))), '前の版の返事数は保存し直さない');

  // 届けた問いのようすが、開いてすぐの1画面で分かる（確かめています → 載った！／今は載せません）。みんなの問いも同じ1画面に残る
  const mine = async state => { await fetch('/__mine?state=' + state); await reopen(() => {}); return get('.mine-top'); };
  check(!get('.mine-top'), '届けた問いが無ければ帯を出さない');
  win.localStorage.setItem('toi.read', '[]');
  let strip = await mine('pending');
  check(strip && strip.textContent.includes('確かめています') && strip.textContent.includes('自分の問い'), '確かめているところ');
  check(get('.teen-opening strong').textContent.includes('夜になると') && get('.link-why').textContent.includes('ふあん'), '確認中でも、投稿直後と違う人の問いを気持ちでつなぐ');
  check(!strip.textContent.includes('届いています'), '別の問いの返事を自分宛てとしない');
  click('#bnav [data-wnav]');
  check(cards()[0].dataset.wid === 's', '確認中のノートと見る欄の先頭は同じ');
  click('[data-wend]');
  strip = get('.mine-top');
  check(strip.getBoundingClientRect().bottom <= get('.teen-opening').getBoundingClientRect().top, '帯は、みんなの問いの上');
  check(get('.teen-opening').getBoundingClientRect().bottom < get('#bnav').getBoundingClientRect().top, '帯があっても、みんなの問いが最初の1画面に入る');
  layout();
  strip = await mine('live');
  check(strip.textContent.includes('載った！'), '載った');
  strip = await mine('answered');
  check(!strip && get('[data-open="m1:a1"]').textContent.includes('なんで自分の問いは、すぐ載らないんだろう'), '公開一覧の範囲外にある自分の問いにも、承認済みの封筒が届く');
  strip = await mine('held');
  check(strip.textContent.includes('今は載せません') && strip.querySelector('.crisis'), '載せないときは、理由と相談先をそのまま');
  strip = await mine('older-held');
  check(strip.querySelector('details:not([open]) .mine-row') && strip.querySelector(':scope > .crisis')?.getBoundingClientRect().height, '前に届けた問いを開かずに相談先が読める');
  layout();

  for (const step of [2,3]) {
    await reopen(state => { state.teenTab='feel'; Object.assign(state.tf,{step, feel:'moyamoya', before:3}); }, '[data-part]');
    check(get('[data-part]') && !get('.scale'), '前の強さ・出来事の途中からも再開');
  }

  // 前の版にあった「手直しの1枚」の途中（sending）で閉じた端末が開いても、問いができた1枚に出る（止まらない・勝手に送らない）
  const old = 'なんで前の版の途中でも開けるんだろう';
  await reopen(state => { state.teenTab = 'feel'; state.tf = { step:6, feel:'nande', direct:true, before:0, tpl:0, parts:[], free:true, q:old, ans:'', after:0, sending:true, stop:false, counted:false }; }, '#sendQ');
  check(get('#sendQ') && get('#sendQ').value === old && get('#doSend') && get('[data-fin=keep]'), '前の版の途中の端末でも、問いができた1枚');
  layout();
  click('[data-fin=keep]');
  for (let i = 0; i < 100 && !get('.end-reading'); i++) await pause(25);
  check(get('.end-reading .other')?.textContent.includes(reply), '書き終えた所では、過去に読了した人の返事も空の問いより先に');
  // 複数の返事を読んで別分野へ。言葉は作らず、実際に届いた複数の立場を読む。
  await fetch('/__list?mode=voices');
  await reopen(state => {
    state.teenTab='feel';
    Object.assign(state.tf,{step:6,feel:'moyamoya',q:old,ans:'まだわからない',free:true});
  }, '#sendQ');
  click('[data-fin=keep]');
  for (let i=0; i<100 && !get('.end-reading'); i++) await pause(25);
  check(get('.end-reading').textContent.includes(reply) && get('.end-reading').textContent.includes('練習の時間も好き') && !get('.end-reading').textContent.includes('確認中の返事'), '書いたあとに違う立場の承認済みの返事を並べる');
  // 終わりの画面から、同じ問いの全文へ（見る欄は、札で見せた問いから始まる）
  check(shown(doc.querySelectorAll('.endcard .btn-primary, .end-doors .btn, .end-reading .btn')).length===2, '終わりの画面の次の一歩は2つまで');
  openRead(get('.end-doors [data-act=twatch]').dataset.wfirst);
  check(get('.tbq .others').children.length===3, '開いた先は全員分');
  check(get('.tbq .nextq').textContent.includes('学校・勉強'), '次に進む分野が開く前から分かる');
  layout();
  await fetch('/__list?mode=empty');
  await reopen(() => {}, '#noteSec');
  click('#bnav [data-wnav]');
  check(!get('.wcard'), '公開一覧が空なら札を作らない');
  await fetch('/__list?mode=long');
  doc.dispatchEvent(new Event('visibilitychange'));
  for (let i = 0; i < 100 && !get('.wcard'); i++) await pause(25);
  check(get('.wcard .w-read'), '読み込み中に見る欄を開いても、届いた札をその場に出す');
  frame.height = '600';
  await pause(80);
  const card = cards()[0];
  check(card.querySelector('.watch-next .t').textContent.length >= 70 && card.querySelector('.w-read').getBoundingClientRect().bottom <= card.querySelector('.wbody').getBoundingClientRect().bottom, '背の低い画面でも長い予告が全文を開くボタンを押し出さない');
  // 重い気持ちから来たら、問いができた1枚のすぐ下（投稿の前）に話せるところ。1つだけ
  await new Promise(resolve => { frame.onload = resolve; frame.src = '/?exp=rr1:show&feel=kanashii'; });
  doc = frame.contentDocument;
  for (let i = 0; i < 100 && !get('[data-act=landgo]'); i++) await pause(25);
  click('[data-act=landgo]');
  fill('[data-part="0"]', 'テスト');
  fill('[data-part="1"]', 'うまくいかない');
  click('[data-act=tnext]');
  click('[data-start]');
  check(get('#sendQ') && doc.querySelectorAll('#flowSoft').length === 1, '話せるところは1つ');
  check(get('#crisisSlot').nextElementSibling === get('#flowSoft') && !get('#flowSoft').hidden, '重い気持ちでは、できた問いのすぐ下に話せるところ');
  fill('#sendQ', '消えたい');
  check(get('#crisisSlot .crisis') && get('#flowSoft').hidden, '大きいカードが出たら重ねない');
  // 見るだけの入口: 書きかけの流れがあっても、開くとすぐ見る欄。閉じたらノート（書く流れ・気持ちの選択に落とさない）
  await new Promise(resolve => { frame.onload = resolve; frame.src = '/?exp=rr1:show#read'; });
  doc = frame.contentDocument;
  for (let i = 0; i < 100 && !get('#watch .wcard[data-wid]'); i++) await pause(25);
  check(get('#watch .wcard[data-wid]') && !get('.feels') && !get('#sendQ'), '#read は開くとすぐ見る欄');
  check(get('#bnav [data-wnav][aria-current=page]'), '#read では下のナビの「みんなの問い」が光る');
  click('#watch [data-act=twClose]');
  check(!get('#watch') && !get('.feels') && !get('#sendQ') && get('#bnav [data-tab=home][aria-current=page]'), '見る欄を閉じたらノートへ');
  check(get('.w-closed') && !get('.w-closed strong'), '閉じた直後は新しい問いを押し出さない');

  // #read の同じタブでは、短い表示だけで読了していなくても先頭を繰り返さない。
  const visit = async src => {
    await new Promise(resolve => { frame.onload = resolve; frame.src = src; });
    doc = frame.contentDocument;
    if(src !== 'about:blank') for(let i=0;i<100&&!get('.wcard');i++) await pause(25);
  };
  await fetch('/__list?mode=journey');
  frame.width='320'; frame.height='568';
  await visit('about:blank');
  await visit('/?nocount=1#read');
  layout();
  const start = get('.wcard').dataset.wid;
  check(start!=='self' && get('.wpeek') && get('.w-support'), '自分の問いは除外し、狭い画面にも返事と相談先');
  for(let i=0;i<100&&!JSON.parse(win.sessionStorage.getItem('toi.counts')||'{}').qs?.includes(start);i++) await pause(25);
  await visit('about:blank');
  await visit('/?nocount=1#read');
  check(get('.wcard').dataset.wid!==start, '同じ端末で最初に見た問いを反復しない');
  layout();
  const seen = new Set([start]);
  for(let i=0;i<7;i++){
    const id=get('.wcard').dataset.wid;
    check(!seen.has(id)&&id!=='self', '自分の問い・既出を除く');
    seen.add(id);
    click('.watch-next');
  }
  check(get('.wend [data-act=twMore]') && get('.wend [data-wend]'), '区切りから終わるか進むかを選べる');
  click('[data-act=twMore]');
  check(!seen.has(get('.wcard').dataset.wid), '次の区切りで既出を繰り返さない');
  click('.watch-next');
  check(get('.wend') && !get('[data-act=twMore]'), '残りがないときは終わる');
  await fetch('/__list?mode=mixed');
  await visit('about:blank');
  await visit('/?nocount=1#read');
  check(get('.wpeek')&&!get('.book-peek'), '人の返事と古典が両方あるときは人の声を予告');
  click('.w-read');
  check(get('.w-letter p').textContent===reply && (get('.w-letter').compareDocumentPosition(get('.books')) & Node.DOCUMENT_POSITION_FOLLOWING), '開いても人の全文より後に古典');
  check(!get('.reading').textContent.includes('確認中の返事'), '両方あるときも保留は除く');
  layout();
}

test('中高生が問いから入り、書く・読む・自分の問いを書く・区切る（390px）', {
  skip: !executable && 'Chrome / Edge が見つからない', timeout: 45000,
}, async t => {
  const web = new URL('../', import.meta.url);
  const calls = [];
  let mineState = '';   // この端末で届けた問いのようす（'' ＝届けていない／pending／live／held）。歩く側が /__mine で切り替える
  let extra = false;    // 返事も古典の言葉も無い問い n を足すか。歩く側が /__extra で切り替える
  let listMode = '';
  const files = new Map([
    ['/', ['index.html', 'text/html']], ['/watch.css', ['watch.css', 'text/css']], ['/assets/mark-kamo.png', ['assets/mark-kamo.png', 'image/png']],
    ...['counts', 'reads', 'experiments', 'watch', 'watch-art'].map(name => [`/js/${name}.mjs`, [`js/${name}.mjs`, 'text/javascript']]),
  ]);
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const send = (type, body) => { res.setHeader('Content-Type', type + '; charset=utf-8'); res.end(body); };
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; worker-src 'none'");
    if (url.pathname === '/walk') return send('text/html', `<!doctype html><meta charset="utf-8"><iframe width="390" height="844" src="/?exp=rr1:show"></iframe><pre id="result"></pre><script>
      window.onload=async()=>{try{await (${walk})(${JSON.stringify(question)},${JSON.stringify(reply)});result.textContent="WALK_OK"}catch(e){result.textContent=e.stack}}</script>`);
    if (files.has(url.pathname)) {
      const [filename, type] = files.get(url.pathname);
      return send(type, await readFile(new URL(filename, web)));
    }
    if (url.pathname === '/js/config.js') return send('text/javascript', 'export const SUPABASE_URL=location.origin, SUPABASE_ANON_KEY="local";');
    // 返事の無い問い s には、古典の言葉を1つ（見る欄の「読む」が残る札を作るため）
    if (url.pathname === '/data/perspectives.json') return send('application/json', JSON.stringify({ v: 2, items: { s: { voices: [{ key: 'kenko', name: '兼好', text: 'つれづれなるままに', ref: '徒然草 序段', easy: '説明の表示テスト' }] } } }));
    if (url.pathname === '/__mine') { mineState = url.searchParams.get('state') || ''; return send('text/plain', 'ok'); }
    if (url.pathname === '/__extra') { extra = url.searchParams.get('on') === '1'; return send('text/plain', 'ok'); }
    if (url.pathname === '/__list') { listMode = url.searchParams.get('mode'); return send('text/plain', 'ok'); }
    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      const name = url.pathname.split('/').at(-1);
      let data = '';
      for await (const part of req) data += part;
      calls.push({ name, args: JSON.parse(data) });
      const answers = [{ id:'r', role:'地域の大人', body:reply }];
      const answered = mineState === 'answered';
      const held = mineState === 'held' || mineState === 'older-held';
      const sent = mineState ? [{ id:'m1', body:'なんで自分の問いは、すぐ載らないんだろう', feel:'moyamoya', status:answered ? 'live' : held ? 'held' : mineState, reason:held ? 'support' : null, answers:answered ? [{id:'a1', role:'地域の大人', body:reply}] : [] }] : [];
      if (mineState === 'older-held') sent.unshift(...['new1','new2'].map(id => ({ id, body:question, status:'pending', answers:[] })));
      const values = {
        next_questions: listMode === 'empty' ? [] : [{id:'q',body:question,answers}, {id:'s',feel:'fuan',body:'なんで夜になると考えごとが増える？',answers:[]},
          ...(extra ? [{id:'n',feel:'tsukare',body:'なんで休みの日も、つかれてるんだろう',answers:[]}] : [])],
        next_mine: { questions:sent, replies:[{id:'held', question_id:'q', status:'held', body:'確認中の返事'}], thanks:[] }, next_experiments_on:[],
      };
      if (listMode === 'voices') values.next_questions = [
        {id:'v1', theme_label:'生き方', feel:'moyamoya', body:question, answers:[...answers, {id:'r2',role:'地域の大人',body:'わたしも迷う'}, {id:'r3',role:'スタッフ',body:'練習の時間も好き'}]},
        {id:'v2', theme_label:'学校・勉強', feel:'moyamoya', body:'なんで学校では好きなことを選べないの？', answers:[]}
      ];
      if (listMode === 'mixed') values.next_questions = [{id:'s',body:question,answers}];
      if (listMode === 'journey') values.next_questions = Array.from({length:10},(_,i)=>({
        id:i?'journey'+i:'self',mine:i===0,body:'問いの表示テスト '+i,answers
      }));
      if (listMode === 'long') values.next_questions = ['long1','long2'].map(id => ({id, body:'帰り道に見える同じ空なのに、'.repeat(6), answers}));
      return send('application/json', JSON.stringify(values[name] ?? null));
    }
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(Number(process.env.TOI_TEST_PORT||0), '127.0.0.1', resolve));
  t.after(() => server.close());
  const profile = await mkdtemp(path.join(tmpdir(), 'toi-teen-test-'));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(profile)), path.resolve(tmpdir()));
    await rm(profile, {recursive:true, force:true, maxRetries:3, retryDelay:100});
  });
  const {stdout} = await promisify(execFile)(executable, ['--headless', '--disable-gpu', '--no-first-run',
    // 隔てた環境（GitHub の Linux など）: 砂場なし・ソフトウェア描画（--in-process-gpu は Linux で描画の仕組みが見つからず落ちる）
    ...(process.env.TOI_TEST_ISOLATED === '1' ? ['--no-sandbox', '--disable-dev-shm-usage', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--in-process-gpu']),
    '--disable-background-networking', '--hide-scrollbars', '--force-prefers-reduced-motion',
    '--virtual-time-budget=12000', '--dump-dom', '--user-data-dir=' + profile,
    `http://127.0.0.1:${server.address().port}/walk`], {timeout:35000, windowsHide:true});
  assert.equal(stdout.match(/<pre id="result">([\s\S]*?)<\/pre>/)?.[1], 'WALK_OK');
  assert.ok(!calls.some(c => c.name === 'next_ask'), '相談先の言葉もノートの本文も送信しない');
  const events = calls.filter(c => c.name === 'next_count').map(c => c.args);
  assert.ok(['think','view','q_open','next_tap','note_after','stop'].every(ev => events.some(e => e.p_event === ev)));
  assert.ok(events.every(e => Object.keys(e).every(k => ['p_event','p_src','p_side'].includes(k))));
});

