/**
 * app.js - なんでポスト 本番フロントエンド制御 & ルーティング
 * ES Module (ビルド不要・素の ES Modules)
 */

import {
  DEFAULT_THEMES,
  DEFAULT_NICKNAME,
  MAX_BODY_LENGTH,
  PROMPT_CHIPS,
  createInitialState,
  validateQuestionDraft,
  countCharacters,
  truncateForDisplay,
  creditLink,
  activeSiteLinks,
  getPromptHint,
  resolveRoute,
  loadMyQuestions,
  saveMyQuestion,
  removeMyQuestion,
  loadSeenAnswerIds,
  markAnswerAsSeen,
  matchMyQuestions,
  calculateUnreadCount
} from "./core.mjs";

import {
  isConfigured,
  listThemes,
  listQuestions,
  getQuestion,
  getPublicQuestionsByIds,
  postQuestion,
  watchQuestion,
  linkLineQuestions,
  myLineQuestions,
  myLineNotes,
  deleteLineNote,
  reactToAnswer,
  pushPublicKey,
  savePush,
  deletePush,
  makePushHandoff,
  takePushHandoff,
  appToday,
  appDraw,
  appSetPrefs,
  appAnswer,
  appShareNote,
  appMyNotes,
  appDeleteNote,
  staffPairStart,
  staffStatus,
  staffQueue,
  staffDecide,
  staffLeave,
  listReplySnippets
} from "./api.js";
import {
  loadStaffToken, forgetStaffToken, formatPairCode, pairSql, untilText, flagChips, FLAG_INFO, originText, postedText, badgeText,
  createReview, currentItem, remaining, advance, reviewHeld, STAFF_REASON_TEXT
} from "./staff.mjs";
import {
  checkAnswer, isSos, reasonText, SOS_CONTACTS, SOS_LEAD, SOS_TAIL, telHref, MAX_ANSWER_LENGTH,
  FREQUENCIES, isFrequency, frequencyText, selectableThemes, toggleTheme, themesLabel, noteStatus, deliveredText,
  ANSWER_MINUTES, answerClock, clockText, loadDraft, saveDraft, clearDraft
} from "./standalone.mjs";
import { lineReady, watchUrl, watchRequest, viewRequest, lineIdToken, lineIdTokenIfLoggedIn, lineBootstrap, FRIEND_URL } from "./line.js";
import {
  PUSH_TEST_KEY, pushReady, manifestFor, TUTORIAL, PLATFORMS, PLATFORM_LABELS, STATE_TEXT, HANDOFF_REASON_TEXT,
  platformOf, isIos, isStandalone, pushState, turnOn, turnOff, setQuestions,
  formatHandoffCode, isHandoffCode, INSTALL_STEPS, isInAppBrowser, externalUrl, markHasNotes, hasNotes, noticeAsk
} from "./push.mjs";

// 答える・今日の問い・ノートは、ブラウザで開いただけの人にも出す（2026-11-14 本人「Webで回答するまではできて、その通知を受け取るにはアプリ化の案内をする」）。
// pushOn が握るのは「通知の操作（#notify）を出すか」だけ。試しのあいだは ?pushtest で開いた端末と、ホーム画面のアイコンから開いたときだけ（PUSH_PUBLIC）。
// それ以外の人が通知を受け取ろうとしたら、ホーム画面に置く案内（#app）へ送る
let safeStorage = null;
try { safeStorage = window.localStorage; } catch { /* 使えない */ }
const pushOn = pushReady({ search: location.search, storage: safeStorage, standalone: isStandalone(window) });
// 通知を頼む先（アプリなら通知の画面、ブラウザならホーム画面に置く案内）
const noticeHref = pushOn ? "#notify" : "#app";
// Android の Chrome が出す「ホーム画面に置けます」の合図。取っておき、#app のボタンで出す（勝手には出さない）
let installPrompt = null;
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  installPrompt = e;
  if (currentRenderedRoute === "app") renderApp();
});
window.addEventListener("appinstalled", () => { installPrompt = null; });
// 試しの端末では、ホーム画面に置いたアイコンも ?pushtest つきで開くように manifest を差し替える
document.querySelector('link[rel="manifest"]')?.setAttribute("href", manifestFor(pushOn));

// ホーム画面に置けるように、また通知を受け取れるように、service worker を置く（sw.js）。
// sw.js はいつも通信で新しい版を取るので、入れ替わっても読み直さない（書きかけの問いを消さないため）
if ("serviceWorker" in navigator && location.protocol !== "file:") {
  navigator.serviceWorker.register("sw.js").catch(() => { /* 置けなくても、いつもどおり開ける */ });
}

// アプリケーション状態
const state = createInitialState();
state.isConfigured = isConfigured();

// DOM 要素参照
const mainContainer = document.getElementById("main-content");
const liveAnnouncer = document.getElementById("live-announcer");
const navInboxBadge = document.getElementById("nav-inbox-badge");
const bottomInboxBadge = document.getElementById("bottom-inbox-badge");
const configBanner = document.getElementById("app-config-banner");
const appDialog = document.getElementById("app-dialog");
const dialogTitle = document.getElementById("dialog-title");
const dialogDesc = document.getElementById("dialog-desc");
const dialogConfirmBtn = document.getElementById("dialog-confirm-btn");
const dialogCancelBtn = document.getElementById("dialog-cancel-btn");

let pendingRemoveQuestionId = null;
// LINE とつないで出した問い（受付画面で「LINE で知らせてもらう」を出さない）
const lineLinkedIds = new Set();
let activePromptChipId = null;
let currentRenderedRoute = null;

/**
 * スクリーンリーダー向けアナウンス
 * @param {string} message
 */
function announce(message) {
  if (liveAnnouncer) {
    liveAnnouncer.textContent = "";
    setTimeout(() => {
      liveAnnouncer.textContent = message;
    }, 50);
  }
}

/**
 * 安全な HTML エスケープ
 * @param {string} str
 * @returns {string}
 */
function escapeHtml(str) {
  if (!str) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

/**
 * ナビゲーションバーの未読バッジ & アクティブ状態更新
 * @param {string} currentRoute
 */
// 下のタブは3つ（ホーム・問いを書く・じぶん）。行き先がどのタブに属すか
const ME_ROUTES = ["me", "inbox", "notes", "today", "notify", "app", "receipt"];
function navGroup(route) {
  const head = String(route || "home").split("/")[0].split("?")[0];
  if (head === "question" || head === "home" || head === "") return "home";
  if (ME_ROUTES.includes(head)) return "me";
  return head;
}

function updateNavigation(currentRoute) {
  const localQuestions = loadMyQuestions(localStorage);
  const seenIds = loadSeenAnswerIds(localStorage);
  const matched = matchMyQuestions(localQuestions, state.publicQuestions);
  const unreadCount = calculateUnreadCount(matched, seenIds);

  if (navInboxBadge) {
    if (unreadCount > 0) {
      navInboxBadge.textContent = String(unreadCount);
      navInboxBadge.hidden = false;
    } else {
      navInboxBadge.hidden = true;
    }
  }

  if (bottomInboxBadge) {
    bottomInboxBadge.hidden = unreadCount === 0;
  }

  // デスクトップナビ
  document.querySelectorAll(".desktop-nav-link").forEach(link => {
    const route = link.getAttribute("data-route");
    if (route === navGroup(currentRoute)) {
      link.classList.add("active");
    } else {
      link.classList.remove("active");
    }
  });

  // モバイル下部ナビ
  document.querySelectorAll(".bottom-nav-item").forEach(item => {
    const route = item.getAttribute("data-bottom-route");
    if (route === navGroup(currentRoute)) {
      item.classList.add("active");
    } else {
      item.classList.remove("active");
    }
  });
}

/**
 * データの初期読み込み & 同期
 */
async function syncData() {
  if (configBanner) {
    configBanner.hidden = state.isConfigured;
  }

  if (!state.isConfigured) {
    return;
  }

  try {
    // テーマ一覧
    const themes = await listThemes();
    if (themes && themes.length > 0) {
      state.themes = themes;
    }

    // 公開問い一覧
    // ぜんぶ読む（ジャンルは手元で絞る。きょうの1問が、絞り込みや件数で人によって変わらないように）
    const questions = await listQuestions({ limit: 500 });
    state.publicQuestions = questions;
    // ホームのカードに出す、返事の出だし（問いごとに最初の1つ）
    try {
      const snips = new Map();
      for (const a of await listReplySnippets()) if (!snips.has(a.question_id)) snips.set(a.question_id, a);
      state.replySnips = snips;
    } catch (e) {
      console.error(e);
    }

    // ローカル投稿のステータス同期
    const localQuestions = loadMyQuestions(localStorage);
    if (localQuestions.length > 0) {
      const ids = localQuestions.map(q => q.id);
      const matchedPubs = await getPublicQuestionsByIds(ids);
      // ローカル問いの表示用キャッシュを更新
      state.matchedQuestions = matchMyQuestions(localQuestions, matchedPubs);
    }
  } catch (err) {
    console.error("データの同期中にエラーが発生しました:", err);
  }
}

/* ==========================================================================
   各画面のレンダラー
   ========================================================================== */

// ホームに一度に出す件数（「もっと見る」で増やす）
const HOME_ANSWERED_STEP = 8;
const HOME_WAITING_STEP = 6;
let homeAnsweredShown = HOME_ANSWERED_STEP;
let homeWaitingShown = HOME_WAITING_STEP;
// 「答える」から問いのページへ来たら、答える欄まで進める
let jumpToAnswer = false;

/** ジャンルで絞った問い（きょうの1問には使わない） */
function themedQuestions() {
  return state.selectedThemeId === "all"
    ? state.publicQuestions
    : state.publicQuestions.filter(q => q.theme_id === state.selectedThemeId);
}

/** 返事の出だし（ホームのカードに2行ぶん） */
function replySnippet(questionId) {
  const r = state.replySnips?.get(questionId);
  if (!r) return "";
  const text = String(r.body ?? "").replace(/\s+/g, " ").trim();
  return text.length > 64 ? `${text.slice(0, 64)}…` : text;
}

/**
 * 1. ホーム (#home)
 * 上から: きょうの1問 → 大人の返事がある問い → あなたの答えを待っている問い → なんでポストって？
 * （設計: AIOS core/projects/toi-corner/specs/ux-rebuild-20261114.md §2-2）
 */
function renderHome(shouldFocusHeading = true) {
  const lead = firstQuestion();
  const leadCount = Number(lead?.answer_count || 0);
  const list = themedQuestions();
  const answered = list.filter(q => Number(q.answer_count || 0) > 0);
  const waiting = list.filter(q => Number(q.answer_count || 0) === 0);

  mainContainer.innerHTML = `
    <div class="home-wrap">
      ${!state.isConfigured ? `
        <div class="card p-lg" style="text-align: center; border-style: dashed;">
          <h1 id="home-heading" tabindex="-1" style="font-size: 1.0625rem; font-weight: 700; color: var(--color-vivid-blue); margin-bottom: 8px;">設定が未完了です</h1>
          <p style="font-size: 0.875rem; line-height: 1.6;">Supabase の接続情報が設定されていません。<br>
            <code>web/js/config.example.js</code> を <code>web/js/config.js</code> にコピーし、URL と anon key を設定してください。</p>
        </div>` : lead ? `
      <section class="home-lead" aria-labelledby="home-heading">
        <p class="home-lead-label">きょうの1問</p>
        <h1 id="home-heading" class="home-lead-question" tabindex="-1">${escapeHtml(lead.body)}</h1>
        <div class="home-lead-actions">
          <a href="#question/${escapeHtml(lead.id)}" class="btn btn-primary home-lead-answer" data-jump-answer>答える</a>
          <a href="#question/${escapeHtml(lead.id)}" class="home-lead-read">${leadCount > 0 ? `大人の返事を読む（${leadCount}件）` : "この問いのページへ"}</a>
        </div>
        <p id="home-today" class="home-lead-mine" hidden></p>
      </section>` : `
      <section class="home-lead" aria-labelledby="home-heading">
        <h1 id="home-heading" class="home-lead-question" tabindex="-1">なんでポスト</h1>
        <p class="home-lead-mine">問いを読み込めませんでした。少し待ってから、もう一度開いてください。</p>
      </section>`}

      ${state.isConfigured ? `
      <div class="topic-filter-tabs" role="group" aria-label="ジャンルで絞り込み">
        <button type="button" class="filter-tab-btn ${state.selectedThemeId === "all" ? "active" : ""}"
                aria-pressed="${state.selectedThemeId === "all"}" data-theme="all">すべて</button>
        ${state.themes.map(theme => `
          <button type="button" class="filter-tab-btn ${state.selectedThemeId === theme.id ? "active" : ""}"
                  aria-pressed="${state.selectedThemeId === theme.id}" data-theme="${escapeHtml(theme.id)}">${escapeHtml(theme.label)}</button>`).join("")}
      </div>

      <section class="home-section" aria-labelledby="question-list-title">
        <h2 id="question-list-title" class="home-section-title">大人の返事がある問い</h2>
        ${answered.length === 0 ? `<p class="home-empty">このジャンルには、まだ返事のある問いがありません。</p>` : `
        <div class="replied-list">
          ${answered.slice(0, homeAnsweredShown).map(q => `
            <a href="#question/${escapeHtml(q.id)}" class="replied-card">
              <h3 class="replied-question">${escapeHtml(q.body)}</h3>
              ${replySnippet(q.id) ? `<p class="replied-snippet">${escapeHtml(replySnippet(q.id))}</p>` : ""}
              <span class="replied-meta">${escapeHtml(q.theme_label || "")}${q.theme_label ? "・" : ""}返事 ${Number(q.answer_count)}件</span>
            </a>`).join("")}
        </div>
        ${answered.length > homeAnsweredShown ? `<button type="button" class="btn btn-secondary btn-block home-more" id="btn-more-answered">もっと見る（あと ${answered.length - homeAnsweredShown} 件）</button>` : ""}`}
      </section>

      <section class="home-section" aria-labelledby="waiting-title">
        <h2 id="waiting-title" class="home-section-title">あなたの答えを待っている問い</h2>
        ${waiting.length === 0 ? `<p class="home-empty">このジャンルの問いには、どれも返事が付いています。</p>` : `
        <ul class="waiting-list">
          ${waiting.slice(0, homeWaitingShown).map(q => `
            <li><a href="#question/${escapeHtml(q.id)}" class="waiting-row" data-jump-answer>
              <span class="waiting-question">${escapeHtml(q.body)}</span>
              <span class="waiting-go">答えてみる</span>
            </a></li>`).join("")}
        </ul>
        ${waiting.length > homeWaitingShown ? `<button type="button" class="btn btn-secondary btn-block home-more" id="btn-more-waiting">もっと見る（あと ${waiting.length - homeWaitingShown} 件）</button>` : ""}`}
      </section>

      <section class="home-about" aria-labelledby="home-about-title">
        <h2 id="home-about-title" class="home-about-title">問いは、世界の見方をふやす。</h2>
        <p class="home-about-text">「なんで？」を入れると、親でも先生でもない地域の大人から返事が届きます。名前は出ません。答えがひとつに決まらなくても、そこから見えてくるものがある。</p>
        <div class="home-about-actions">
          <a href="#ask" class="btn btn-primary">問いを書く</a>
          <a href="#about" class="home-lead-read">なんでポストについて</a>
        </div>
      </section>` : ""}
    </div>
  `;

  if (shouldFocusHeading) document.getElementById("home-heading")?.focus();

  fillHomeToday();

  mainContainer.querySelectorAll("[data-jump-answer]").forEach(a => {
    a.addEventListener("click", () => { jumpToAnswer = true; });
  });

  document.getElementById("btn-more-answered")?.addEventListener("click", () => {
    const from = homeAnsweredShown;
    homeAnsweredShown += HOME_ANSWERED_STEP * 2;
    renderHome(false);
    mainContainer.querySelectorAll(".replied-card")[from]?.focus();
  });
  document.getElementById("btn-more-waiting")?.addEventListener("click", () => {
    const from = homeWaitingShown;
    homeWaitingShown += HOME_WAITING_STEP * 3;
    renderHome(false);
    mainContainer.querySelectorAll(".waiting-row")[from]?.focus();
  });

  // ジャンルの絞り込み（手元の一覧を絞るだけ。きょうの1問は変えない）
  document.querySelectorAll(".filter-tab-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const selected = btn.getAttribute("data-theme");
      state.selectedThemeId = selected;
      homeAnsweredShown = HOME_ANSWERED_STEP;
      homeWaitingShown = HOME_WAITING_STEP;
      renderHome(false);
      document.querySelector(`.filter-tab-btn[data-theme="${selected}"]`)?.focus();
      announce("ジャンルを切り替えました");
    });
  });
}

/**
 * じぶん (#me)
 * 自分の問いと返事・ノート・今日の問いの届き方・知らせ、の入口を1画面に（設計 §2-4）
 */
function renderMe() {
  const localQuestions = loadMyQuestions(localStorage);
  const unread = calculateUnreadCount(matchMyQuestions(localQuestions, state.publicQuestions), loadSeenAnswerIds(localStorage));
  let granted = false;
  try { granted = window.Notification?.permission === "granted"; } catch { /* 読めない */ }
  const row = (href, title, text, badge = "") => `
    <li><a href="${href}" class="me-row">
      <span class="me-row-main"><span class="me-row-title">${title}${badge}</span><span class="me-row-text">${text}</span></span>
      <span class="me-row-go" aria-hidden="true">›</span>
    </a></li>`;
  mainContainer.innerHTML = `
    <div class="inbox-container">
      <div class="inbox-header">
        <h1 id="me-heading" class="inbox-h1" tabindex="-1">じぶん</h1>
        <p class="inbox-desc">あなたが書いたものは、この端末で開いたときだけ見えます。名前もメールもいりません。</p>
      </div>
      <ul class="me-list">
        ${row("#inbox", "自分の問いと、届いた返事", localQuestions.length ? `出した問い ${localQuestions.length}件` : "まだ問いを出していません",
          unread > 0 ? ` <span class="me-badge" aria-label="新しい返事 ${unread}件">${unread}</span>` : "")}
        ${row("#notes", "ノート", "問いに答えて書いたこと。読めるのはあなただけ")}
        ${row("#today", "今日の問い", "毎日・週1で届くようにする。ジャンルも選べる")}
        ${row(noticeHref, "知らせを受け取る", granted ? "この端末に届きます" : "返事や問いが届いたら、スマホに知らせる")}
      </ul>
      <p class="notify-note"><a href="#about">なんでポストについて</a>・<a href="#why">なぜ問うの？</a></p>
    </div>
  `;
  document.getElementById("me-heading")?.focus();
}

/**
 * 2. 投稿作成画面 (#ask)
 */
function renderAsk() {
  const currentDraft = state.currentDraft || { body: "", nickname: "", theme_id: "" };
  const currentCount = countCharacters(currentDraft.body);
  const isOver = currentCount > MAX_BODY_LENGTH;
  const activeHint = activePromptChipId ? getPromptHint(activePromptChipId) : null;

  mainContainer.innerHTML = `
    <div class="compose-container">
      <div class="compose-header">
        <h1 id="compose-heading" class="compose-h1" tabindex="-1">問いを書く</h1>
        <p class="compose-supporting">まとまっていなくても大丈夫。</p>
      </div>

      <!-- プロンプトチップ（任意のヒント） -->
      <section class="prompt-chips-section" aria-label="書き出しのヒント">
        <div class="prompt-chips-title">書き出しのヒント（選ばなくても書けます）</div>
        <div class="prompt-chips-list" role="group" aria-label="ヒントのキーワード">
          ${PROMPT_CHIPS.map(chip => `
            <button type="button" 
                    class="chip-btn ${activePromptChipId === chip.id ? 'active' : ''}" 
                    data-chip-id="${chip.id}"
                    aria-pressed="${activePromptChipId === chip.id}">
              ${chip.label}
            </button>
          `).join('')}
        </div>
        <div id="chip-hint-area" aria-live="polite">
          ${activeHint ? `
            <div class="chip-hint-box">
              <strong>${activeHint.label}のヒント:</strong> ${activeHint.hint}
            </div>
          ` : ""}
        </div>
      </section>

      <!-- 投稿フォーム -->
      <form id="ask-form" novalidate>
        <div class="form-group">
          <label for="ask-body" class="form-label">
            問い・話してみたいこと <span style="color: var(--color-vivid-blue);">*</span>
          </label>
          <textarea id="ask-body" 
                    name="body" 
                    class="form-textarea" 
                    rows="5" 
                    placeholder="いま気になっていること、ふと思ったこと、言葉にしにくいモヤモヤなど..."
                    aria-describedby="body-helper char-count body-error"
                    required>${escapeHtml(currentDraft.body)}</textarea>
          
          <div class="textarea-footer-row">
            <span id="body-helper" class="exact-helper-text">一文でも送れます。</span>
            <span id="char-count" class="char-counter ${isOver ? 'error' : ''}">
              ${currentCount} / ${MAX_BODY_LENGTH}
            </span>
          </div>
          <div id="body-error" class="error-message-text" role="alert"></div>
        </div>

        <div class="form-group">
          <label for="ask-nickname" class="form-label">
            ニックネーム <span class="form-label-optional">（省略すると「${DEFAULT_NICKNAME}」）</span>
          </label>
          <input type="text" 
                 id="ask-nickname" 
                 name="nickname" 
                 class="form-input" 
                 maxlength="20"
                 placeholder="例: ゆき、ななし"
                 value="${escapeHtml(currentDraft.nickname || '')}">
        </div>

        <div class="form-group">
          <label for="ask-theme" class="form-label">
            テーマ <span class="form-label-optional">（省略可）</span>
          </label>
          <select id="ask-theme" name="theme_id" class="form-select">
            <option value="" ${!currentDraft.theme_id ? 'selected' : ''}>指定なし（未設定）</option>
            ${state.themes.map(t => `
              <option value="${t.id}" ${currentDraft.theme_id === t.id ? 'selected' : ''}>${escapeHtml(t.label)}</option>
            `).join('')}
          </select>
        </div>

        <div class="form-actions" style="margin-top: 24px;">
          <button type="submit" id="btn-to-confirm" class="btn btn-primary btn-block">
            内容を確認する
          </button>
        </div>
      </form>
    </div>
  `;

  const h1 = document.getElementById("compose-heading");
  if (h1) h1.focus();

  const bodyTextarea = document.getElementById("ask-body");
  const nicknameInput = document.getElementById("ask-nickname");
  const themeSelect = document.getElementById("ask-theme");
  const charCountEl = document.getElementById("char-count");
  const bodyErrorEl = document.getElementById("body-error");
  const form = document.getElementById("ask-form");

  function saveFormToDraft() {
    state.currentDraft = {
      body: bodyTextarea.value,
      nickname: nicknameInput.value,
      theme_id: themeSelect.value
    };
  }

  // ヒントチップ
  document.querySelectorAll(".chip-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const chipId = btn.getAttribute("data-chip-id");
      activePromptChipId = activePromptChipId === chipId ? null : chipId;
      saveFormToDraft();
      renderAsk();
      const updatedBtn = document.querySelector(`.chip-btn[data-chip-id="${chipId}"]`);
      if (updatedBtn) updatedBtn.focus();
    });
  });

  bodyTextarea.addEventListener("input", () => {
    saveFormToDraft();
    const count = countCharacters(bodyTextarea.value);
    charCountEl.textContent = `${count} / ${MAX_BODY_LENGTH}`;
    if (count > MAX_BODY_LENGTH) {
      charCountEl.classList.add("error");
    } else {
      charCountEl.classList.remove("error");
      bodyErrorEl.textContent = "";
    }
  });

  nicknameInput.addEventListener("input", saveFormToDraft);
  themeSelect.addEventListener("change", saveFormToDraft);

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    saveFormToDraft();

    const validation = validateQuestionDraft(state.currentDraft);
    if (!validation.valid) {
      bodyErrorEl.textContent = validation.errors.body || "入力内容をご確認ください。";
      bodyTextarea.focus();
      announce(validation.errors.body);
      return;
    }

    window.location.hash = "ask/confirm";
  });
}

/**
 * 3. 投稿内容確認画面 (#ask/confirm)
 */
function renderConfirm() {
  if (!state.currentDraft || !state.currentDraft.body.trim()) {
    window.location.hash = "ask";
    return;
  }

  const validation = validateQuestionDraft(state.currentDraft);
  if (!validation.valid) {
    window.location.hash = "ask";
    return;
  }
  const normalized = validation.normalized;
  const themeObj = state.themes.find(t => t.id === normalized.theme_id);
  const themeLabel = themeObj ? themeObj.label : "指定なし";

  mainContainer.innerHTML = `
    <div class="preview-container">
      <div class="compose-header">
        <h1 id="confirm-heading" class="compose-h1" tabindex="-1">内容を確認する</h1>
        <p class="compose-supporting">送る前に、文章と公開範囲を確認できます。</p>
      </div>

      <!-- 送信エラーメッセージ領域 -->
      <div id="submit-error-box" class="card" style="display: none; background-color: var(--color-danger-bg); border-color: var(--color-danger); color: var(--color-danger); padding: 12px 16px; margin-bottom: 20px;" role="alert"></div>

      <!-- 紙片プレビュー -->
      <div class="paper-sheet-card" aria-label="投稿内容のプレビュー">
        <div class="preview-badge-row">
          <span class="badge badge-topic">${escapeHtml(themeLabel)}</span>
          <span class="badge badge-status-pending">スタッフ確認待ち（予定）</span>
        </div>
        <div class="preview-body-text">${escapeHtml(normalized.body)}</div>
        <div class="preview-meta-row">
          <span>表示される名前: <strong>${escapeHtml(normalized.nickname)}</strong></span>
        </div>
      </div>

      <!-- 届く相手と公開基準の明示 -->
      <div class="transparent-audience-notice">
        <div class="transparent-audience-title">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <circle cx="12" cy="12" r="10"></circle>
            <line x1="12" y1="16" x2="12" y2="12"></line>
            <line x1="12" y1="8" x2="12.01" y2="8"></line>
          </svg>
          公開と確認について
        </div>
        <p>公開されると、このサイトを見る人が読めます。スタッフの確認前は公開されません。</p>
      </div>

      <!-- 同意チェックボックス -->
      <label class="checkbox-agree-label">
        <input type="checkbox" id="confirm-agree-checkbox" class="checkbox-agree-input">
        <span>公開内容と注意事項を確認しました</span>
      </label>

      <!-- 操作ボタン -->
      <div class="preview-actions-row">
        <a href="#ask" id="btn-back-to-edit" class="btn btn-secondary">
          ← 直す
        </a>
        <button type="button" id="btn-final-submit" class="btn btn-primary" disabled>
          問いを送る
        </button>
      </div>
    </div>
  `;

  const h1 = document.getElementById("confirm-heading");
  if (h1) h1.focus();

  const agreeCheckbox = document.getElementById("confirm-agree-checkbox");
  const finalSubmitBtn = document.getElementById("btn-final-submit");
  const errorBox = document.getElementById("submit-error-box");

  agreeCheckbox.addEventListener("change", () => {
    finalSubmitBtn.disabled = !agreeCheckbox.checked;
  });

  finalSubmitBtn.addEventListener("click", async () => {
    if (!agreeCheckbox.checked) return;

    // 二重送信防止: ボタン無効化 & スピナー表示
    finalSubmitBtn.disabled = true;
    finalSubmitBtn.textContent = "送信中...";
    errorBox.style.display = "none";

    if (!isConfigured()) {
      errorBox.textContent = "設定が未完了です。Supabase の接続情報（web/js/config.js）を設定するまで投函はできません。";
      errorBox.style.display = "block";
      finalSubmitBtn.disabled = false;
      finalSubmitBtn.textContent = "問いを送る";
      announce("設定が未完了のため送信できませんでした。");
      return;
    }

    // クライアント側で UUID を生成（RLS により returning が取得できないため）
    const newId = (typeof crypto !== "undefined" && crypto.randomUUID)
      ? crypto.randomUUID()
      : `web-${Date.now()}-${Math.floor(Math.random() * 10000)}`;

    try {
      await postQuestion({
        id: newId,
        body: normalized.body,
        nickname: normalized.nickname,
        theme_id: normalized.theme_id
      });

      // 成功時のみ localStorage に保存
      saveMyQuestion(localStorage, {
        id: newId,
        body: normalized.body,
        nickname: normalized.nickname,
        theme_id: normalized.theme_id,
        theme_label: themeLabel,
        created_at: new Date().toISOString()
      });

      state.lastSubmittedId = newId;
      state.currentDraft = null; // 下書きクリア

      // LINE でログインしていれば、この問いを LINE に結ぶ（ほかの端末でも見え、返事がきたら LINE で知らせる）
      try {
        const idToken = await lineIdTokenIfLoggedIn();
        if (idToken && await linkLineQuestions(idToken, [newId]) > 0) lineLinkedIds.add(newId);
      } catch (e) {
        console.warn("LINE に結べませんでした:", e);
      }

      // 受付画面へ遷移
      window.location.hash = `receipt/${newId}`;
    } catch (err) {
      console.error("投函エラー:", err);
      // 下書きは破棄せず画面にエラーを出して再試行可能にする
      errorBox.textContent = `通信に失敗しました (${err.message || "エラーが発生しました"})。下書きは保存されています。もう一度お試しください。`;
      errorBox.style.display = "block";
      finalSubmitBtn.disabled = false;
      finalSubmitBtn.textContent = "問いを送る";
      announce("通信エラーが発生しました。");
    }
  });
}

/**
 * 4. 受付完了画面 (#receipt/:id)
 * @param {string} questionId
 */
function renderReceipt(questionId) {
  const localQuestions = loadMyQuestions(localStorage);
  const matchedQuestion = localQuestions.find(q => q.id === questionId);

  if (!matchedQuestion && state.lastSubmittedId !== questionId) {
    mainContainer.innerHTML = `
      <div class="card p-lg text-center" style="max-width: 500px; margin: 2rem auto;">
        <h2 tabindex="-1">受付情報が見つかりません</h2>
        <p>指定された問いが存在しないか、この端末で直前に送信された問いではありません。</p>
        <div style="margin-top: 1rem;"><a href="#home" class="btn btn-primary">ホームへ戻る</a></div>
      </div>
    `;
    const heading = mainContainer.querySelector("h2");
    if (heading) heading.focus();
    return;
  }

  const bodyText = matchedQuestion ? matchedQuestion.body : "あなたの問いをお預かりしました。";

  mainContainer.innerHTML = `
    <div class="receipt-container">
      <div class="receipt-card paper-settle-animation" aria-labelledby="receipt-heading">
        <div class="receipt-icon-wrap" aria-hidden="true">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="20 6 9 17 4 12"></polyline>
          </svg>
        </div>

        <h1 id="receipt-heading" class="receipt-title" tabindex="-1">問いを受け付けました</h1>
        <p class="receipt-status-text">スタッフが確認中です</p>
        <p class="receipt-sub-notice">まだ公開されていません</p>

        <div class="receipt-preview-snippet">
          <div style="font-size: 0.75rem; color: var(--color-body-muted); margin-bottom: 4px;">お預かりした問い:</div>
          <div>${escapeHtml(bodyText)}</div>
        </div>

        <div class="receipt-actions">
          ${lineLinkedIds.has(questionId) ? `
          <p class="receipt-sub-notice">LINE とつながっているので、返事がきたら「なんでポスト」から知らせます。</p>`
          : lineReady() ? `
          <a href="${watchUrl(questionId)}" class="btn btn-line btn-block">
            返事がきたら LINE で知らせてもらう
          </a>` : ""}
          <a href="${noticeHref}" class="btn btn-outline btn-block">
            返事がきたらスマホに知らせてもらう
          </a>
          <a href="#inbox" class="btn btn-primary btn-block">
            自分への返事を見に行く
          </a>
          <a href="#home" class="btn btn-secondary btn-block">
            みんなの問いへ戻る
          </a>
        </div>
      </div>
    </div>
  `;

  const h1 = document.getElementById("receipt-heading");
  if (h1) h1.focus();

  announce("問いを受け付けました。スタッフが確認中です。");
}

/**
 * 5. 自分への返事 / インボックス (#inbox)
 */
async function renderInbox() {
  const lineLinked = await syncLineQuestions();
  const localQuestions = loadMyQuestions(localStorage);
  const seenIds = loadSeenAnswerIds(localStorage);

  let publicQuestionsForUser = [];
  if (isConfigured() && localQuestions.length > 0) {
    try {
      publicQuestionsForUser = await getPublicQuestionsByIds(localQuestions.map(q => q.id));
    } catch (e) {
      console.error(e);
    }
  }

  const userQuestions = matchMyQuestions(localQuestions, publicQuestionsForUser);

  mainContainer.innerHTML = `
    <div class="inbox-container">
      <div class="inbox-header">
        <h1 id="inbox-heading" class="inbox-h1" tabindex="-1">自分への返事</h1>
        <p class="inbox-desc">あなたが送った問いの確認状況や、届いた大人からの返事を読めます。</p>
        ${lineReady() ? (lineLinked ? `
          <p class="inbox-desc">LINE とつながっています。ほかの端末や LINE の中で出した問いも、ここに出ます。返事がきたら「なんでポスト」から知らせます。
            <a href="#notes">LINE で答えたノート →</a></p>
        ` : `
          <button type="button" class="btn btn-line btn-sm" id="btn-line-connect" style="margin-top: 12px;">LINE とつなぐ（ほかの端末と同じ一覧にする）</button>
        `) : ""}
        <p class="inbox-desc"><a href="${noticeHref}">返事がきたらスマホに知らせてもらう →</a></p>
      </div>

      <div class="inbox-list" id="inbox-questions-list">
        ${userQuestions.length === 0 ? `
          <div class="card" style="text-align: center; padding: 36px 20px;">
            <p style="font-size: 1rem; color: var(--color-body); font-weight: 600; margin-bottom: 8px;">まだ投稿した問いがありません</p>
            <p style="font-size: 0.875rem; color: var(--color-body-muted); margin-bottom: 20px;">「問いを書く」から自由に言葉を置いてみてください。</p>
            <a href="#ask" class="btn btn-primary">問いを書く</a>
          </div>
        ` : userQuestions.map(q => {
          let statusBadgeHtml = "";
          let statusExplain = "";

          if (q.status === "pending") {
            statusBadgeHtml = '<span class="badge badge-status-pending">スタッフ確認中</span>';
            statusExplain = "決まりと AI が内容を確かめています（気になるものは運営が読みます）。まだ公開されていません。";
          } else if (q.status === "waiting") {
            statusBadgeHtml = '<span class="badge badge-status-waiting">公開中・返事待ち</span>';
            statusExplain = "公開されました。大人の返事を待っています。";
          } else if (q.status === "answered") {
            statusBadgeHtml = '<span class="badge badge-status-answered">返事が届きました</span>';
            statusExplain = `大人から ${q.answerCount} 件の返事が届いています。クリックして読めます。`;
          }

          const isUnread = !seenIds.has(q.id) && q.status === "answered";
          const isPubliclyViewable = q.isPublic;

          return `
            <article class="inbox-card ${isUnread ? 'has-unread' : ''}">
              <div class="inbox-card-top">
                <div>
                  ${statusBadgeHtml}
                  <span class="badge badge-topic" style="margin-left: 4px;">${escapeHtml(q.theme_label)}</span>
                </div>
                ${isUnread ? '<span class="badge" style="background-color: var(--color-vivid-blue); color: #fff;">新着返信</span>' : ""}
              </div>

              ${isPubliclyViewable ? `
                <a href="#question/${q.id}" class="inbox-body-link">
                  ${escapeHtml(q.body)}
                </a>
              ` : `
                <div class="inbox-body-text">
                  ${escapeHtml(q.body)}
                </div>
              `}

              <p class="inbox-status-explain">${statusExplain}</p>

              <div class="inbox-card-actions">
                ${isPubliclyViewable ? `
                  <a href="#question/${q.id}" class="btn btn-secondary btn-sm">
                    ${q.status === 'answered' ? '返事を読む' : '公開ページを見る'}
                  </a>
                ` : `
                  <span class="inbox-status-tag">確認中（まだ公開されていません）</span>
                `}
                ${lineReady() && q.status !== "answered" ? `
                  <a href="${watchUrl(q.id)}" class="btn btn-line btn-sm">LINE で知らせてもらう</a>
                ` : ""}
                <button type="button" class="btn btn-outline btn-sm btn-remove-local" data-id="${q.id}">
                  一覧から消す
                </button>
              </div>
            </article>
          `;
        }).join('')}
      </div>
    </div>
  `;

  const h1 = document.getElementById("inbox-heading");
  if (h1) h1.focus();

  document.getElementById("btn-line-connect")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = "LINE につないでいます…";
    try {
      await lineIdToken();   // ログインしていなければ LINE のログイン画面へ移り、この画面に戻ってくる
      await renderInbox();
    } catch (err) {
      console.error(err);
      btn.disabled = false;
      btn.textContent = "LINE につながりませんでした。もう一度";
    }
  });

  // 端末内一覧からの削除
  document.querySelectorAll(".btn-remove-local").forEach(btn => {
    btn.addEventListener("click", () => {
      const qId = btn.getAttribute("data-id");
      openRemoveDialog(qId);
    });
  });
}

/**
 * LINE でログインしていれば、この端末の問いを LINE に結び、ほかの端末で出した問いをこの端末の一覧に取り込む。
 * つながっていれば true
 */
async function syncLineQuestions() {
  if (!isConfigured()) return false;
  const idToken = await lineIdTokenIfLoggedIn();
  if (!idToken) return false;
  try {
    const localIds = loadMyQuestions(localStorage).map(q => q.id);
    await linkLineQuestions(idToken, localIds);
    for (const q of await myLineQuestions(idToken)) {
      if (localIds.includes(q.id)) continue;
      saveMyQuestion(localStorage, {
        id: q.id,
        body: q.body,
        nickname: q.nickname || "",
        theme_id: q.theme_id,
        theme_label: q.theme_label,
        created_at: q.created_at
      });
    }
    return true;
  } catch (e) {
    console.warn("LINE との同期に失敗しました:", e);
    return false;
  }
}

/**
 * 5-2. LINE で答えたノート (#notes)
 * 公式LINE「なんでポスト」に届いた問いへ、トークで答えたもの。LINE でログインした本人だけが読める
 */
async function renderNotes() {
  // この端末（ブラウザ・アプリ）で答えたノート（と、LINE でログインしていれば LINE のノート）
  if (isConfigured()) {
    await renderAppNotes();
    return;
  }
  if (!lineReady() || !isConfigured()) {
    mainContainer.innerHTML = `
      <div class="card p-lg text-center" style="max-width: 500px; margin: 2rem auto;">
        <h1 id="notes-heading" tabindex="-1" class="inbox-h1">ノート</h1>
        <p>LINE の「なんでポスト」で答えたことが、ここに残ります。いまは準備中です。</p>
        <div style="margin-top: 1rem;"><a href="#home" class="btn btn-primary">みんなの問いへ</a></div>
      </div>
    `;
    document.getElementById("notes-heading")?.focus();
    return;
  }

  mainContainer.innerHTML = `
    <div class="inbox-container"><div class="card p-lg text-center"><p style="color: var(--color-body-muted);">LINE につないでいます…</p></div></div>
  `;

  let notes = null;
  let idToken = null;
  try {
    idToken = await lineIdToken();   // ログインしていなければ LINE のログイン画面へ移り、ここに戻ってくる
    notes = await myLineNotes(idToken);
  } catch (e) {
    console.error(e);
  }

  const fmt = (iso) => {
    try {
      return new Date(iso).toLocaleDateString("ja-JP", { month: "long", day: "numeric" });
    } catch {
      return "";
    }
  };

  mainContainer.innerHTML = `
    <div class="inbox-container">
      <div class="inbox-header">
        <h1 id="notes-heading" class="inbox-h1" tabindex="-1">自分のノート</h1>
        <p class="inbox-desc">LINE の「なんでポスト」に届いた問いへ、トークで答えたことが残ります。読めるのはあなただけです。</p>
      </div>
      <div class="inbox-list">
        ${notes === null ? `
          <div class="card" style="text-align: center; padding: 36px 20px;">
            <p style="font-weight: 600; margin-bottom: 8px;">LINE で確かめられませんでした</p>
            <p style="font-size: 0.875rem; color: var(--color-body-muted);">少し待ってから、もう一度開いてください。</p>
          </div>
        ` : notes.length === 0 ? `
          <div class="card" style="text-align: center; padding: 36px 20px;">
            <p style="font-weight: 600; margin-bottom: 8px;">まだノートがありません</p>
            <p style="font-size: 0.875rem; color: var(--color-body-muted); margin-bottom: 20px;">LINE の「なんでポスト」で「問い」と打つと、問いが1つ届きます。思ったことをそのまま打つと、ここに残ります。</p>
            <a href="${FRIEND_URL}" class="btn btn-line">「なんでポスト」を開く</a>
          </div>
        ` : notes.map(n => `
          <article class="inbox-card">
            <div class="inbox-card-top">
              <div>
                <span class="badge badge-topic">${escapeHtml(fmt(n.created_at))}</span>
                ${n.published ? '<span class="badge badge-status-answered" style="margin-left: 4px;">サイトに載っています</span>'
                  : n.shared ? '<span class="badge badge-status-pending" style="margin-left: 4px;">サイトに送った・確認中</span>' : ""}
              </div>
            </div>
            ${n.question_body ? `
              <p class="inbox-status-explain">${n.question_id ? `<a href="#question/${escapeHtml(n.question_id)}">「${escapeHtml(n.question_body)}」</a>` : `「${escapeHtml(n.question_body)}」`}</p>
            ` : ""}
            <div class="inbox-body-text" style="white-space: pre-wrap;">${escapeHtml(n.body)}</div>
            <div class="inbox-card-actions">
              <button type="button" class="btn btn-outline btn-sm btn-delete-note" data-id="${escapeHtml(n.id)}">消す</button>
            </div>
          </article>
        `).join("")}
      </div>
    </div>
  `;
  document.getElementById("notes-heading")?.focus();

  document.querySelectorAll(".btn-delete-note").forEach(btn => {
    btn.addEventListener("click", async () => {
      // 確かめはブラウザのダイアログを使わず、2回押しにする（LINE の中ではダイアログで止まりやすい）
      if (btn.dataset.armed !== "1") {
        btn.dataset.armed = "1";
        btn.textContent = "もう一度押すと消えます";
        return;
      }
      btn.disabled = true;
      try {
        await deleteLineNote(idToken, btn.dataset.id);
        btn.closest("article")?.remove();
        announce("ノートを消しました。");
      } catch (e) {
        console.error(e);
        btn.disabled = false;
        btn.textContent = "消せませんでした。もう一度";
      }
    });
  });
}

/* ==========================================================================
   LINE なしで答える（standalone.mjs・supabase/app-standalone.sql）。ブラウザでもホーム画面のアプリでも、だれにでも出す
   LINE のトークでしていたこと（問いが届く・答える・ノートに残す・みんなに見せる）を、この端末だけでできるようにする
   ========================================================================== */

/** 相談先（何より先に出す。送っていないことも書く） */
function sosHtml() {
  return `
    <div class="sos-box" role="alert" tabindex="-1">
      <p class="sos-lead">${escapeHtml(SOS_LEAD)}</p>
      <ul class="sos-list">
        ${SOS_CONTACTS.map(c => `
          <li><a class="sos-tel" href="${telHref(c.tel)}"><strong>${escapeHtml(c.name)}</strong>
            <span class="sos-num">${escapeHtml(c.tel)}</span></a><span class="sos-when">${escapeHtml(c.when)}</span></li>`).join("")}
      </ul>
      <p class="sos-tail">${escapeHtml(SOS_TAIL)}</p>
    </div>`;
}

/** 答える欄（今日の問い・問いのページ）。書き出してから答える。はじめてから ANSWER_MINUTES 分のうちに書けたものを答えにする */
function answerFormHtml(questionId) {
  return `
    <form class="answer-form" data-question="${escapeHtml(questionId)}" novalidate>
      <div class="answer-out" aria-live="polite"></div>
      <div class="answer-intro">
        <p class="answer-intro-title">${ANSWER_MINUTES}分で書く</p>
        <p class="notify-text">まず、思いつくまま書き出す。それから答えを書く。はじめてから${ANSWER_MINUTES}分のうちに書けたものが、あなたの答え。</p>
        <button type="button" class="btn btn-primary btn-block btn-answer-start">はじめる（${ANSWER_MINUTES}分）</button>
      </div>
      <div class="answer-work" hidden>
        <p class="answer-clock" role="timer">残り <strong class="answer-clock-left">${clockText(ANSWER_MINUTES * 60000)}</strong></p>
        <label for="journal-body" class="form-label">1. 書き出す</label>
        <textarea id="journal-body" class="form-textarea answer-journal" rows="5"
                  placeholder="浮かんだこと、引っかかったこと、反対の考え。順番もまとまりもいらない。"
                  aria-describedby="journal-helper"></textarea>
        <p id="journal-helper" class="exact-helper-text">書き出しはこの端末だけ。どこにも送りません。</p>
        <label for="answer-body" class="form-label">2. あなたの答え</label>
        <textarea id="answer-body" class="form-textarea answer-body" rows="5" maxlength="${MAX_ANSWER_LENGTH}"
                  placeholder="書き出しから、いちばん言いたいことを。まとまっていなくて大丈夫。"
                  aria-describedby="answer-helper"></textarea>
        <button type="button" class="btn btn-outline btn-sm btn-copy-journal">書き出しを答えに写す</button>
        <p id="answer-helper" class="exact-helper-text">あなただけのノートに残ります。「みんなに見せる」を選ばないかぎり、だれにも見せません。</p>
        <label class="checkbox-agree-label answer-share-label">
          <input type="checkbox" class="checkbox-agree-input" name="share">
          <span>みんなに見せる（決まりと AI が確かめてから、その問いの下に名前なしで「中高生」として載ります）</span>
        </label>
        <button type="submit" class="btn btn-primary btn-block">ノートに残す</button>
        <button type="button" class="btn-text answer-reset">やめて消す</button>
      </div>
    </form>`;
}

/**
 * 答える欄を動かす。onNext があれば、残したあとに「次の問い」を出す
 * @param {HTMLElement} root
 * @param {{ onNext?: () => void }} [opts]
 */
function bindAnswerForm(root, { onNext } = {}) {
  const form = root.querySelector(".answer-form");
  if (!form) return;
  const questionId = form.dataset.question;
  const out = form.querySelector(".answer-out");
  const intro = form.querySelector(".answer-intro");
  const work = form.querySelector(".answer-work");
  const clock = form.querySelector(".answer-clock");
  const journal = form.querySelector(".answer-journal");
  const textarea = form.querySelector(".answer-body");
  const submit = form.querySelector("button[type=submit]");
  const reset = form.querySelector(".answer-reset");
  let draft = loadDraft(safeStorage, questionId);
  let timer = null;
  let warned = false;

  const save = () => {
    if (!draft) return;
    draft.journal = journal.value;
    draft.answer = textarea.value;
    saveDraft(safeStorage, questionId, draft);
  };
  const tick = () => {
    if (!form.isConnected) { clearInterval(timer); return; }
    const c = answerClock(draft?.startedAt);
    if (c.expired) {
      clearInterval(timer);
      journal.readOnly = true;
      textarea.readOnly = true;
      clock.classList.add("is-over");
      clock.innerHTML = `${ANSWER_MINUTES}分たちました。いま書けているものが、あなたの答え。`;
      return;
    }
    clock.querySelector(".answer-clock-left").textContent = clockText(c.leftMs);
    const low = c.leftMs <= 5 * 60000;
    clock.classList.toggle("is-low", low);
    if (low && !warned) {
      warned = true;
      announce("のこり5分です。");
    }
  };
  const open = () => {
    intro.hidden = true;
    work.hidden = false;
    journal.value = draft.journal;
    textarea.value = draft.answer;
    tick();
    if (!answerClock(draft.startedAt).expired) timer = setInterval(tick, 1000);
  };
  if (draft) open();

  form.querySelector(".btn-answer-start").addEventListener("click", () => {
    draft = { startedAt: Date.now(), journal: "", answer: "" };
    saveDraft(safeStorage, questionId, draft);
    open();
    journal.focus();
    announce(`はじめました。のこり${ANSWER_MINUTES}分です。`);
  });
  journal.addEventListener("input", save);
  textarea.addEventListener("input", save);
  form.querySelector(".btn-copy-journal").addEventListener("click", () => {
    const j = journal.value.trim();
    if (!j) return;
    textarea.value = textarea.value.trim() ? `${textarea.value.trimEnd()}\n${j}` : j;
    save();
    announce("書き出しを答えに写しました。");
  });
  // やめて消す: 2回押しで確かめる（ダイアログは出さない）
  reset.addEventListener("click", () => {
    if (!reset.dataset.armed) {
      reset.dataset.armed = "1";
      reset.textContent = "もう一度押すと、書き出しも答えも消えます";
      return;
    }
    clearInterval(timer);
    clearDraft(safeStorage, questionId);
    draft = null;
    warned = false;
    delete reset.dataset.armed;
    reset.textContent = "やめて消す";
    journal.value = textarea.value = "";
    journal.readOnly = textarea.readOnly = false;
    clock.classList.remove("is-low", "is-over");
    clock.innerHTML = `残り <strong class="answer-clock-left">${clockText(ANSWER_MINUTES * 60000)}</strong>`;
    out.innerHTML = "";
    work.hidden = true;
    intro.hidden = false;
    form.querySelector(".btn-answer-start").focus();
  });

  // 相談先は、答える欄のいちばん上に出して、そこへ移る（何より先に目に入るように）
  const showSos = () => {
    out.innerHTML = sosHtml();
    const box = out.querySelector(".sos-box");
    box?.scrollIntoView({ block: "start", behavior: "smooth" });
    box?.focus({ preventScroll: true });
    announce("相談先を出しました。この答えは送っていません。");
  };
  const showReason = (reason) => {
    out.innerHTML = `<p class="notify-error" role="alert">${escapeHtml(reasonText(reason))}</p>`;
  };

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const share = form.querySelector("input[name=share]").checked;
    const check = checkAnswer(textarea.value);
    // 相談先が要る言葉は、送らずに、何より先に相談先を出す（書き出しは送らないが、そこに書かれていても出す）
    if (isSos(journal.value)) { showSos(); return; }
    if (!check.ok) {
      if (check.reason === "sos") showSos(); else showReason(check.reason);
      return;
    }
    submit.disabled = true;
    out.innerHTML = "";
    let r = null;
    try {
      r = await appAnswer(questionId, check.body, share);
    } catch (err) {
      console.error(err);
    }
    submit.disabled = false;
    if (!r?.ok) {
      if (r?.reason === "sos") showSos(); else showReason(r?.reason);
      return;
    }
    clearInterval(timer);
    clearDraft(safeStorage, questionId);
    markHasNotes(safeStorage);
    const shared = share && r.share?.ok;
    form.outerHTML = answerDoneHtml(r.note_id, { share, shared, shareReason: r.share?.reason, next: Boolean(onNext) });
    const done = root.querySelector(".answer-done");
    done?.querySelector("h3")?.focus();
    announce(shared ? "ノートに残し、サイトに送りました。" : "ノートに残しました。");
    bindAnswerDone(root, { onNext });
  });
}

/** 答えたあとの「知らせを受け取る」の案内（push.mjs の noticeAsk）。答える前には頼まない */
function noticeAskHtml(shared) {
  let permission = "default";
  try { permission = window.Notification?.permission ?? "default"; } catch { /* 読めない */ }
  const ask = noticeAsk({ standalone: isStandalone(window), permission, shared });
  if (!ask) return "";
  return `
      <div class="notice-ask">
        <p class="notice-ask-title">${escapeHtml(ask.title)}</p>
        <p class="notify-text">${escapeHtml(ask.text)}</p>
        <a href="${ask.href}" class="btn btn-primary btn-sm">${escapeHtml(ask.button)}</a>
      </div>`;
}

function answerDoneHtml(noteId, { share, shared, shareReason, next }) {
  let granted = false;
  try { granted = window.Notification?.permission === "granted"; } catch { /* 読めない */ }
  return `
    <div class="answer-done paper-settle-animation">
      <h3 class="answer-done-title" tabindex="-1">ノートに残しました</h3>
      ${shared ? `<p class="notify-text">サイトに送りました。決まりと AI が確かめてから、その問いの下に「中高生」として載ります（名前は出ません）。${granted ? "載ったら、この端末に知らせます。" : ""}</p>`
        : share ? `<p class="notify-error" role="alert">サイトには送れませんでした。${escapeHtml(reasonText(shareReason))}</p>`
        : `<p class="notify-text">ほかの人にも読んでほしくなったら「みんなに見せる」を押してね（決まりと AI が確かめてから、サイトに名前なしで載ります）。</p>`}
      <div class="answer-done-actions">
        ${shared ? "" : `<button type="button" class="btn btn-outline btn-sm btn-share-note" data-id="${escapeHtml(noteId)}">みんなに見せる</button>`}
        ${next ? `<button type="button" class="btn btn-secondary btn-sm btn-next-question">次の問い</button>` : ""}
        <a href="#notes" class="btn btn-secondary btn-sm">ノートを見る</a>
      </div>
      <p class="answer-share-out notify-text" aria-live="polite"></p>
      ${noticeAskHtml(shared)}
    </div>`;
}

function bindAnswerDone(root, { onNext } = {}) {
  root.querySelector(".btn-next-question")?.addEventListener("click", () => onNext?.());
  bindShareButtons(root);
}

/** 「みんなに見せる」ボタン（答えたあと・ノート）。2回押しで確かめる */
function bindShareButtons(root) {
  root.querySelectorAll(".btn-share-note").forEach(btn => {
    btn.addEventListener("click", async () => {
      if (btn.dataset.armed !== "1") {
        btn.dataset.armed = "1";
        btn.textContent = "もう一度押すとサイトに送ります";
        return;
      }
      btn.disabled = true;
      const out = btn.closest(".answer-done, article")?.querySelector(".answer-share-out");
      let r = null;
      try {
        r = await appShareNote(btn.dataset.id);
      } catch (e) {
        console.error(e);
      }
      if (r?.ok) {
        btn.remove();
        if (out) out.textContent = "サイトに送りました。決まりと AI が確かめてから、名前なしで「中高生」として載ります。";
        announce("サイトに送りました。");
      } else {
        btn.disabled = false;
        btn.dataset.armed = "";
        btn.textContent = "みんなに見せる";
        if (out) out.textContent = reasonText(r?.reason);
      }
    });
  });
}

// 頻度とジャンルを選んでいる途中の値（画面を描き直しても残す）
let prefsDraft = null;
// LINE から ?view=notes で来たか（boot で決める。renderAppNotes が LINE のログインまで進めるかに使う）
let cameForLineNotes = false;

function prefsHtml(prefs, { open }) {
  const draft = prefsDraft ?? { frequency: isFrequency(prefs.frequency) && prefs.chosen ? prefs.frequency : "daily", themes: prefs.themes ?? [] };
  prefsDraft = draft;
  const themes = selectableThemes(state.themes);
  const body = `
    <div class="prefs-body">
      <p class="prefs-label" id="prefs-freq-label">問いが届く頻度</p>
      <div class="notify-platforms" role="group" aria-labelledby="prefs-freq-label">
        ${FREQUENCIES.map(f => `<button type="button" class="chip-btn ${draft.frequency === f.id ? "active" : ""}" data-freq="${f.id}" aria-pressed="${draft.frequency === f.id}">${f.label}</button>`).join("")}
      </div>
      <p class="notify-text prefs-freq-text">${escapeHtml(frequencyText(draft.frequency))}</p>
      <p class="prefs-label" id="prefs-genre-label">考えたい問いのジャンル（いくつでも。選ばなければぜんぶ）</p>
      <div class="notify-platforms" role="group" aria-labelledby="prefs-genre-label">
        ${themes.map(t => `<button type="button" class="chip-btn ${draft.themes.includes(t.id) ? "active" : ""}" data-genre="${escapeHtml(t.id)}" aria-pressed="${draft.themes.includes(t.id)}">${escapeHtml(t.label)}</button>`).join("")}
      </div>
      <p class="notify-text">いま：${escapeHtml(themesLabel(state.themes, draft.themes))}</p>
      <button type="button" class="btn btn-primary btn-block" id="btn-prefs-save">これで決める</button>
      <p class="notify-error" id="prefs-out" role="alert"></p>
    </div>`;
  if (!prefs.chosen) {
    return `
      <details class="inbox-card prefs-box" ${open ? "open" : ""}>
        <summary class="prefs-summary">毎日1つ、問いが届くようにする</summary>
        <p class="notify-text">あとでいつでも変えられます。</p>
        ${body}
      </details>`;
  }
  return `
    <details class="inbox-card prefs-box" ${open ? "open" : ""}>
      <summary class="prefs-summary">届く頻度とジャンル：${escapeHtml(FREQUENCIES.find(f => f.id === prefs.frequency)?.label ?? "")}・${escapeHtml(themesLabel(state.themes, prefs.themes))}</summary>
      ${body}
    </details>`;
}

/**
 * 今日の問い (#today)
 * LINE で問いが届くのと同じ。毎日／週1の端末には、決まった時刻に1つ届く。自分で引くこともできる
 */
async function renderToday({ data = null, prefsOpen = false, message = "" } = {}) {
  if (!isConfigured()) {
    mainContainer.innerHTML = `
      <div class="inbox-container"><div class="card p-lg text-center">
        <h1 id="today-heading" tabindex="-1" class="inbox-h1">今日の問い</h1>
        <p>いまは準備中です。</p>
        <div style="margin-top: 1rem;"><a href="#home" class="btn btn-primary">みんなの問いへ</a></div>
      </div></div>
    `;
    document.getElementById("today-heading")?.focus();
    return;
  }
  if (!data) {
    mainContainer.innerHTML = `<div class="inbox-container"><div class="card p-lg text-center"><p style="color: var(--color-body-muted);">読み込み中...</p></div></div>`;
    try {
      data = await appToday();
    } catch (e) {
      console.error(e);
    }
  }
  if (!data?.prefs) {
    mainContainer.innerHTML = `
      <div class="inbox-container"><div class="card p-lg text-center">
        <h1 id="today-heading" tabindex="-1" class="inbox-h1">今日の問い</h1>
        <p>${escapeHtml(REASON_FAILED)}</p>
        <div style="margin-top: 1rem;"><a href="#home" class="btn btn-primary">みんなの問いへ</a></div>
      </div></div>
    `;
    document.getElementById("today-heading")?.focus();
    return;
  }
  const { prefs } = data;
  // まだ届き方を選んでいない人には、設定より先に、きょうの1問（全員同じ）を出す
  const lead = !data.question && !prefs.chosen ? firstQuestion() : null;
  const question = data.question ?? (lead ? { id: lead.id, body: lead.body, theme_label: lead.theme_label, answered: false } : null);
  const wantsPush = (prefs.frequency === "daily" || prefs.frequency === "weekly")
    && !(window.Notification && window.Notification.permission === "granted");

  mainContainer.innerHTML = `
    <div class="inbox-container today-container">
      <div class="inbox-header">
        <h1 id="today-heading" class="inbox-h1" tabindex="-1">今日の問い</h1>
        <p class="inbox-desc">届いた問いに、思ったことを書いてみて。あなただけのノートに残ります。</p>
      </div>


      ${message ? `<p class="notify-error" role="alert">${escapeHtml(message)}</p>` : ""}

      ${question ? `
        <article class="question-sheet today-sheet" aria-labelledby="today-question">
          <div class="question-sheet-top">
            <span class="badge badge-topic">${escapeHtml(question.theme_label || "未分類")}</span>
            ${question.answered ? '<span class="badge badge-status-answered">答えた問い</span>' : ""}
          </div>
          <p class="today-when">${lead ? "きょうの1問" : escapeHtml(deliveredText(question))}</p>
          <h2 id="today-question" class="question-sheet-h1 today-question">${escapeHtml(question.body)}</h2>
          <p class="today-links"><a href="#question/${escapeHtml(question.id)}">この問いへの大人の返事を読む →</a></p>
        </article>
        <section class="answer-section" aria-label="この問いに答える">
          ${question.answered ? `<p class="notify-text">この問いには、もう答えています。思ったことが増えたら、もう一度書けます。</p>` : ""}
          ${answerFormHtml(question.id)}
        </section>
        <div class="today-actions">
          <button type="button" class="btn btn-secondary btn-sm" id="btn-draw">別の問いを引く</button>
          <a href="#notes" class="btn btn-secondary btn-sm">自分のノート</a>
        </div>
      ` : `
        <div class="card today-empty">
          <p style="font-weight: 600; margin-bottom: 8px;">${prefs.chosen ? "いま届いている問いはありません" : "選ぶと、さっそく1つ届きます"}</p>
          ${prefs.chosen ? `<button type="button" class="btn btn-primary" id="btn-draw">問いを引く</button>` : ""}
        </div>
      `}

      ${prefsHtml(prefs, { open: prefsOpen })}

      ${wantsPush ? `<p class="notify-note"><a href="${noticeHref}">問いが届いたら、スマホに知らせてもらう →</a></p>` : ""}
      <p class="notify-note">答えは、あなたが「みんなに見せる」を選ばないかぎり、だれにも見せません。ここは人が読んでいる場所ではないので、つらいときはページのいちばん下の相談窓口へ。</p>
    </div>
  `;
  document.getElementById("today-heading")?.focus();

  bindAnswerForm(mainContainer, { onNext: () => drawToday() });

  document.getElementById("btn-draw")?.addEventListener("click", () => drawToday());

  mainContainer.querySelectorAll("[data-freq]").forEach(btn => {
    btn.addEventListener("click", () => {
      prefsDraft = { ...prefsDraft, frequency: btn.dataset.freq };
      renderToday({ data, prefsOpen: true });
      document.querySelector(`[data-freq="${btn.dataset.freq}"]`)?.focus();
    });
  });
  mainContainer.querySelectorAll("[data-genre]").forEach(btn => {
    btn.addEventListener("click", () => {
      prefsDraft = { ...prefsDraft, themes: toggleTheme(prefsDraft.themes, btn.dataset.genre) };
      renderToday({ data, prefsOpen: true });
      document.querySelector(`[data-genre="${btn.dataset.genre}"]`)?.focus();
    });
  });
  document.getElementById("btn-prefs-save")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const next = await appSetPrefs(prefsDraft.frequency, prefsDraft.themes);
      prefsDraft = null;
      await renderToday({ data: next });
      announce(`届き方を決めました。${frequencyText(next.prefs.frequency)}`);
    } catch (err) {
      console.error(err);
      btn.disabled = false;
      const out = document.getElementById("prefs-out");
      if (out) out.textContent = REASON_FAILED;
    }
  });
}

const REASON_FAILED = reasonText("failed");

async function drawToday() {
  let next = null;
  try {
    next = await appDraw();
  } catch (e) {
    console.error(e);
  }
  if (!next?.prefs) {
    await renderToday({ message: REASON_FAILED });
    return;
  }
  await renderToday({ data: next, message: next.ok ? "" : reasonText(next.reason) });
  if (next.ok) announce("問いを1つ引きました。");
}

/**
 * はじめて開いた人（届き方をまだ選んでいない）に見せる、きょうの1問。設定より先に、答えられる問いを出す。
 * 載っている問いから日替わりで1つ（同じ日はだれにでも同じ問い。館の中の話＝miacis は出さない）
 */
function firstQuestion() {
  const all = state.publicQuestions.filter(q => q && q.id && q.theme_id !== "miacis")
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));   // 読み込みの並びに左右されないように
  // 大人の返事がある問いから選ぶ（最初の1画面で、問いと「返事を読む」の両方が見える）。無ければぜんぶから
  const replied = all.filter(q => Number(q.answer_count || 0) > 0);
  const list = replied.length ? replied : all;
  if (list.length === 0) return null;
  const day = Math.floor((Date.now() + 9 * 3600000) / 86400000);   // 日本の日付で切り替える
  return list[day % list.length];
}

/** ホームのいちばん上の「今日の問い」（開くと届いている問い。まだ届き方を選んでいない人には、きょうの1問） */
async function fillHomeToday() {
  const box = document.getElementById("home-today");
  if (!box) return;
  let data = null;
  try {
    data = await appToday();
  } catch (e) {
    console.error(e);
    return;
  }
  if (!box.isConnected || !data?.prefs) return;
  const q = data.question;
  // きょうの1問は全員に同じ。届き方を選んだ人に別の問いが届いていれば、その入口を1行だけ足す
  if (q && q.id !== firstQuestion()?.id) {
    box.innerHTML = `<a href="#today">あなたに届いた問い${q.answered ? "（答えた）" : ""}: ${escapeHtml(q.body)} →</a>`;
    box.hidden = false;
  } else if (!data.prefs.chosen) {
    box.innerHTML = `<a href="#today">毎日1つ、届くようにする →</a>`;
    box.hidden = false;
  }
}

/** 自分のノート（この端末で答えたもの）。LINE でログインしていれば、LINE で答えたノートも下に出す */
async function renderAppNotes() {
  mainContainer.innerHTML = `<div class="inbox-container"><div class="card p-lg text-center"><p style="color: var(--color-body-muted);">読み込み中...</p></div></div>`;
  let notes = null;
  try {
    notes = await appMyNotes();
  } catch (e) {
    console.error(e);
  }
  // LINE のリッチメニューやトークから「ノート」で来た人は、これまでどおりそのまま LINE でログインして LINE のノートまで出す
  // （ログインしていなければ LINE のログイン画面へ移り、ここに戻ってくる）。ほかの人には、ボタンを押したときだけ
  let lineToken = null;
  if (lineReady()) {
    try {
      lineToken = cameForLineNotes ? await lineIdToken() : await lineIdTokenIfLoggedIn();
    } catch (e) {
      console.error(e);
    }
  }
  let lineNotes = null;
  if (lineToken) {
    try {
      lineNotes = await myLineNotes(lineToken);
    } catch (e) {
      console.error(e);
    }
  }

  mainContainer.innerHTML = `
    <div class="inbox-container">
      <div class="inbox-header">
        <h1 id="notes-heading" class="inbox-h1" tabindex="-1">自分のノート</h1>
        <p class="inbox-desc">この端末で問いに答えたことが残ります。読めるのはあなただけです（「みんなに見せる」を選んだものは、決まりと AI が確かめてからサイトに載ります）。</p>
      </div>
      <div class="inbox-list">
        ${notes === null ? `
          <div class="card" style="text-align: center; padding: 36px 20px;">
            <p style="font-weight: 600; margin-bottom: 8px;">ノートを読めませんでした</p>
            <p style="font-size: 0.875rem; color: var(--color-body-muted);">少し待ってから、もう一度開いてください。</p>
          </div>
        ` : notes.length === 0 ? `
          <div class="card" style="text-align: center; padding: 36px 20px;">
            <p style="font-weight: 600; margin-bottom: 8px;">まだノートがありません</p>
            <p style="font-size: 0.875rem; color: var(--color-body-muted); margin-bottom: 20px;">今日の問いや、みんなの問いのページで「答える」と、ここに残ります。</p>
            <a href="#today" class="btn btn-primary">今日の問いへ</a>
          </div>
        ` : notes.map(n => noteCardHtml(n, { app: true })).join("")}
      </div>
      ${lineReady() ? `
        <div class="inbox-header" style="margin-top: 28px;">
          <h2 class="notify-step-title">LINE で答えたノート</h2>
          ${lineToken ? "" : `<button type="button" class="btn btn-line btn-sm" id="btn-line-notes">LINE で答えたノートも見る</button>`}
        </div>
        ${lineToken ? `<div class="inbox-list">${lineNotes === null ? `<p class="notify-text">LINE で確かめられませんでした。</p>`
          : lineNotes.length === 0 ? `<p class="notify-text">LINE で答えたノートはまだありません。</p>`
          : lineNotes.map(n => noteCardHtml(n, { app: false })).join("")}</div>` : ""}
      ` : ""}
    </div>
  `;
  document.getElementById("notes-heading")?.focus();

  document.getElementById("btn-line-notes")?.addEventListener("click", async (e) => {
    e.currentTarget.disabled = true;
    try {
      await lineIdToken();   // ログインしていなければ LINE のログイン画面へ移り、ここに戻ってくる
      await renderAppNotes();
    } catch (err) {
      console.error(err);
      e.currentTarget.disabled = false;
    }
  });
  bindShareButtons(mainContainer);
  bindDeleteNoteButtons(mainContainer, async (btn) => {
    if (btn.dataset.kind === "line") return deleteLineNote(lineToken, btn.dataset.id);
    return appDeleteNote(btn.dataset.id);
  });
}

const noteDate = (iso) => {
  try {
    return new Date(iso).toLocaleDateString("ja-JP", { month: "long", day: "numeric" });
  } catch {
    return "";
  }
};

function noteCardHtml(n, { app }) {
  const st = noteStatus(n);
  return `
    <article class="inbox-card">
      <div class="inbox-card-top">
        <div>
          <span class="badge badge-topic">${escapeHtml(noteDate(n.created_at))}</span>
          ${st.key === "published" ? `<span class="badge badge-status-answered" style="margin-left: 4px;">${st.label}</span>`
            : st.key === "shared" ? `<span class="badge badge-status-pending" style="margin-left: 4px;">${st.label}</span>` : ""}
        </div>
      </div>
      ${n.question_body ? `
        <p class="inbox-status-explain">${n.question_id ? `<a href="#question/${escapeHtml(n.question_id)}">「${escapeHtml(n.question_body)}」</a>` : `「${escapeHtml(n.question_body)}」`}</p>
      ` : ""}
      <div class="inbox-body-text" style="white-space: pre-wrap;">${escapeHtml(n.body)}</div>
      <div class="inbox-card-actions">
        ${app && st.key === "private" && n.question_body ? `<button type="button" class="btn btn-outline btn-sm btn-share-note" data-id="${escapeHtml(n.id)}">みんなに見せる</button>` : ""}
        <button type="button" class="btn btn-outline btn-sm btn-delete-note" data-id="${escapeHtml(n.id)}" data-kind="${app ? "app" : "line"}">消す</button>
      </div>
      <p class="answer-share-out notify-text" aria-live="polite"></p>
    </article>`;
}

/** 「消す」ボタン（2回押し。LINE の中ではブラウザのダイアログで止まりやすいので使わない） */
function bindDeleteNoteButtons(root, remove) {
  root.querySelectorAll(".btn-delete-note").forEach(btn => {
    btn.addEventListener("click", async () => {
      if (btn.dataset.armed !== "1") {
        btn.dataset.armed = "1";
        btn.textContent = "もう一度押すと消えます";
        return;
      }
      btn.disabled = true;
      try {
        await remove(btn);
        btn.closest("article")?.remove();
        announce("ノートを消しました。");
      } catch (e) {
        console.error(e);
        btn.disabled = false;
        btn.textContent = "消せませんでした。もう一度";
      }
    });
  });
}

/** 下のナビ（スマホ）と上のナビに「今日の問い」「ノート」を足す（ブラウザでも答えられるので、だれにでも出す） */
function setupAppNav() {
  return;   // 2026-11-14: タブは3つにして index.html に直接書いた（あとから足すと、読み込みのときにがたつく）
  // eslint-disable-next-line no-unreachable
  if (!isConfigured()) return;
  const bottom = document.querySelector(".bottom-nav-inner");
  if (bottom && !bottom.querySelector('[data-bottom-route="today"]')) {
    const item = (route, label, svg) => {
      const a = document.createElement("a");
      a.href = `#${route}`;
      a.className = "bottom-nav-item";
      a.setAttribute("data-bottom-route", route);
      a.innerHTML = `<svg class="bottom-nav-icon" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${svg}</svg><span class="bottom-nav-label">${label}</span>`;
      return a;
    };
    bottom.prepend(item("today", "今日の問い", '<circle cx="12" cy="12" r="4"></circle><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"></path>'));
    bottom.insertBefore(item("notes", "ノート", '<path d="M4 4h12l4 4v12H4z"></path><path d="M8 12h8M8 16h5"></path>'),
      bottom.querySelector('[data-bottom-route="inbox"]'));
    bottom.classList.add("bottom-nav-inner--five");
  }
  const desktop = document.querySelector(".desktop-nav-list");
  if (desktop && !desktop.querySelector('[data-route="today"]')) {
    const li = (route, label) => {
      const el = document.createElement("li");
      el.innerHTML = `<a href="#${route}" class="desktop-nav-link" data-route="${route}">${label}</a>`;
      return el;
    };
    desktop.prepend(li("today", "今日の問い"));
    const inbox = desktop.querySelector('[data-route="inbox"]')?.closest("li");
    desktop.insertBefore(li("notes", "ノート"), inbox ?? null);
  }
}

/**
 * 6. 問い詳細画面 (#question/:id)
 * @param {string} questionId
 */
/** 問いのページのいちばん下に出す「つぎの問い」（返事のある別の問いを、いまの問いの次から順に） */
function nextQuestionHtml(currentId) {
  const list = state.publicQuestions.filter(q => Number(q.answer_count || 0) > 0 && q.theme_id !== "miacis");
  if (list.length < 2 && !list.some(q => q.id !== currentId)) return "";
  const at = list.findIndex(q => q.id === currentId);
  const next = list[(at + 1) % list.length];
  if (!next || next.id === currentId) return "";
  return `
      <nav class="next-question" aria-label="つぎの問い">
        <a href="#question/${escapeHtml(next.id)}" class="next-question-link">
          <span class="next-question-label">つぎの問い</span>
          <span class="next-question-body">${escapeHtml(next.body)}</span>
          <span class="next-question-meta">返事 ${Number(next.answer_count)}件 →</span>
        </a>
      </nav>`;
}

async function renderDetail(questionId) {
  mainContainer.innerHTML = `
    <div class="detail-container">
      <div class="card p-lg text-center" style="max-width: 500px; margin: 2rem auto;">
        <p style="color: var(--color-body-muted);">読み込み中...</p>
      </div>
    </div>
  `;

  let question = null;
  if (isConfigured()) {
    try {
      question = await getQuestion(questionId);
    } catch (e) {
      console.error(e);
    }
  }

  if (!question) {
    mainContainer.innerHTML = `
      <div class="card p-lg text-center" style="max-width: 500px; margin: 2rem auto;">
        <h1 id="detail-not-found-heading" tabindex="-1" style="font-family: var(--font-heading); font-size: 1.25rem; font-weight: 800; margin-bottom: 8px;">問いが見つかりません</h1>
        <p style="font-size: 0.9375rem; color: var(--color-body-muted); margin-bottom: 20px;">この問いは存在しないか、まだ公開されていない可能性があります。</p>
        <div><a href="#home" class="btn btn-primary">みんなの問いに戻る</a></div>
      </div>
    `;
    const h1 = document.getElementById("detail-not-found-heading");
    if (h1) h1.focus();
    return;
  }

  // 閲覧時に既読マーク
  markAnswerAsSeen(localStorage, questionId);
  updateNavigation(`question/${questionId}`);

  const answerCount = (question.answers || []).length;
  let statusBadgeHtml = answerCount > 0
    ? `<span class="badge badge-status-answered">返事 ${answerCount}件</span>`
    : '<span class="badge badge-status-waiting">返事を待っています</span>';

  mainContainer.innerHTML = `
    <div class="detail-container">
      <a href="#home" class="detail-back-link">
        ← みんなの問いに戻る
      </a>

      <!-- 問いの紙片 -->
      <article class="question-sheet" aria-labelledby="question-detail-title">
        <div class="question-sheet-top">
          <span class="badge badge-topic">${escapeHtml(question.theme_label || "未分類")}</span>
          ${question.credit ? '<span class="badge badge-credit">ポッドキャストの問い</span>' : ""}
          ${statusBadgeHtml}
        </div>

        <h1 id="question-detail-title" class="question-sheet-h1" tabindex="-1">
          ${escapeHtml(question.body)}
        </h1>

        <div class="question-sheet-author">
          投稿者: <strong>${escapeHtml(question.nickname || DEFAULT_NICKNAME)}</strong>
        </div>
        ${question.credit ? (() => {
          const href = creditLink(question.credit);
          const name = escapeHtml(question.credit);
          return `<div class="question-credit">この問いは ${href ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${name}</a>` : name} からお借りしました。返事はこのサイトの大人が書いたもので、出典元とは関係ありません。</div>`;
        })() : ""}
      </article>

      <!-- 届いている大人の返事セクション (立場のみ表示、氏名・ニックネームは非表示) -->
      <section class="replies-section" aria-labelledby="replies-title">
        <h2 id="replies-title" class="replies-title">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"></path>
          </svg>
          届いている返事
        </h2>

        ${answerCount === 0 ? `
          <div class="no-replies-yet">
            <p style="font-weight: 600; margin-bottom: 4px;">まだ返事は届いていません</p>
            <p style="font-size: 0.8125rem;">スタッフや大人があなたの問いを読んで返事を考えています。</p>
          </div>
        ` : `
          <div class="replies-list">
            ${question.answers.map(reply => `
              <div class="reply-card">
                <div class="reply-header">
                  <div class="reply-author-info">
                    <!-- 個人情報保護のため回答者の氏名・ニックネームは出さず立場のみを公開 -->
                    <span class="reply-author-role">${escapeHtml(reply.role)}</span>
                    ${reply.aiAssisted ? '<span class="reply-ai-note" title="この返事は AI と一緒に考えられました">AI と一緒に考えた返事</span>' : ''}
                  </div>
                </div>
                <div class="reply-body">${escapeHtml(reply.body)}</div>
                ${isConfigured() ? `
                <div class="reply-reactions" role="group" aria-label="この返事への反応">
                  ${REACTIONS.map(r => `<button type="button" class="btn btn-outline btn-sm btn-react" data-answer="${escapeHtml(reply.id)}" data-kind="${r.kind}" aria-pressed="${reacted(reply.id, r.kind)}">${r.label}</button>`).join("")}
                </div>` : ""}
              </div>
            `).join('')}
          </div>
        `}
      </section>

      ${isConfigured() ? `
      <section class="answer-section detail-answer" aria-labelledby="answer-title">
        <h2 id="answer-title" class="replies-title">この問いに答える</h2>
        ${answerFormHtml(question.id)}
      </section>` : ""}
      ${nextQuestionHtml(question.id)}
    </div>
  `;

  const h1 = document.getElementById("question-detail-title");
  if (h1) h1.focus();

  bindAnswerForm(mainContainer);
  if (jumpToAnswer) {
    jumpToAnswer = false;
    const box = mainContainer.querySelector(".detail-answer");
    box?.scrollIntoView({ block: "start" });
    box?.querySelector(".btn-answer-start, .answer-body")?.focus({ preventScroll: true });
  }

  document.querySelectorAll(".btn-react").forEach(btn => {
    btn.addEventListener("click", async () => {
      if (btn.getAttribute("aria-pressed") === "true") return;
      btn.disabled = true;
      try {
        await reactToAnswer(btn.dataset.answer, btn.dataset.kind);
        markReacted(btn.dataset.answer, btn.dataset.kind);
        btn.setAttribute("aria-pressed", "true");
        announce("反応を送りました。だれが押したかは相手にわかりません。");
      } catch (e) {
        console.error(e);
        announce("反応を送れませんでした。");
      } finally {
        btn.disabled = false;
      }
    });
  });
}

// 返事への反応（件数は出さない。押したかどうかだけ、この端末に覚える）
const REACTIONS = [
  { kind: "kyokan", label: "共感した" },
  { kind: "kangaeta", label: "考えさせられた" }
];
const REACTED_KEY = "toi.reacted";
function reactedSet() {
  try {
    return new Set(JSON.parse(localStorage.getItem(REACTED_KEY) || "[]"));
  } catch {
    return new Set();
  }
}
function reacted(answerId, kind) {
  return reactedSet().has(`${answerId}:${kind}`);
}
function markReacted(answerId, kind) {
  try {
    const s = reactedSet();
    s.add(`${answerId}:${kind}`);
    localStorage.setItem(REACTED_KEY, JSON.stringify([...s].slice(-500)));
  } catch {
    // localStorage が使えない
  }
}

/**
 * 7. この場所について (#about)
 */
function renderAbout() {
  mainContainer.innerHTML = `
    <div class="about-container">
      <article class="about-article">
        <h1 id="about-heading" class="about-h1" tabindex="-1">なんでポストについて</h1>
        <img src="assets/lockup-h.png" alt="なんでポスト" width="1200" height="400" style="width:min(100%,420px);height:auto;margin:4px 0 20px" loading="lazy" decoding="async">

        <h2 class="about-subtitle">「なんで？」を入れると、「〜かも」と大人が応えてくれる</h2>
        <p class="about-p">
          山梨県韮崎市とその周りの中高生のための「問いのポスト」です。
          気になったこと、モヤモヤしていることを、名前を出さずに入れると、
          親でも先生でもない地域の大人が、それぞれの考えを書いて返します。
        </p>
        <p class="about-p">
          公式LINE「なんでポスト」を友だちにすると、問いがときどき届きます。答えをトークに打つと、あなただけのノートに残ります。
          紙のポストが置いてある場所でも書けます。
        </p>

        <h2 class="about-subtitle">安心して使えるように</h2>
        <ul class="about-p" style="padding-left:1.2em">
          <li>名前・学校名は出しません。問いも返事も、決まりと AI（Google の Gemini）が確かめてから載せます。気になるものは運営が読みます。</li>
          <li>大人と中高生が、1対1で連絡を取り合うことはありません。</li>
          <li>LINE のトークは、人が読んでいません。つらいときは、相談窓口につないでください（ページのいちばん下にあります）。</li>
        </ul>

        <h2 class="about-subtitle">問いは、世界の見方をふやす。</h2>
        <p class="about-p">
          学校や普段の生活では、「正しい答え」を早く出すことが求められがちです。けれど世の中には、
          すぐに答えが出ないことや、人によって見え方がまったく違うことがたくさんあります。
        </p>
        <p class="about-p">
          「大人も将来が不安になる？」「ふつうってなんだろう？」<br>
          そんな素朴な疑問やモヤモヤをここに投げかけると、いろいろな経験をもつ地域の大人たちが、
          それぞれの視点で返事を持ち寄ります。
        </p>
        <p class="about-p">
          <a href="#why" class="about-link">なぜ問うことが大事なのか →</a>
        </p>

        <h2 class="about-subtitle">ひとことでも、まとまっていなくても。</h2>
        <p class="about-p">
          立派な哲学的な問いである必要はありません。一文だけでも、疑問の形になっていなくても大丈夫です。
          あなたの投げかけたひとことが、誰かにとっての新しい見方のきっかけになります。
        </p>

        ${(() => {
          const links = activeSiteLinks();
          if (links.length === 0) return "";
          return `
        <h2 class="about-subtitle">運営について</h2>
        <p class="about-p">
          なんでポストは「たいど」（山梨県韮崎市）が運営し、返事は地域の大人が書いています。
          返事を書いてみたい大人の方、学校や会社の方は <a href="#adults" class="about-link">大人の方へ</a> をどうぞ。
        </p>
        <ul class="about-links">
          ${links.map(l => `
            <li><a href="${escapeHtml(l.url)}" target="_blank" rel="noopener noreferrer" class="about-link">
              ${escapeHtml(l.label)}
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path>
                <polyline points="15 3 21 3 21 9"></polyline>
                <line x1="10" y1="14" x2="21" y2="3"></line>
              </svg>
            </a></li>
          `).join("")}
        </ul>`;
        })()}

        <div style="margin-top: 28px;">
          <a href="#ask" class="btn btn-primary">問いを書いてみる</a>
        </div>
      </article>
    </div>
  `;

  const h1 = document.getElementById("about-heading");
  if (h1) h1.focus();
}

/**
 * 7-2. 大人の方へ (#adults)
 * 運営 たいど への入口（2026-10-16 本人「運営会社への流入もできるようにしておいて」）。
 * たいど の公式LINE は大人向けなので、このページにだけ置く（中高生の画面には出さない）
 */
const TAIDO_LINE = "https://line.me/R/ti/p/@914vzoom";
const TAIDO_SITE = "https://nirareba0.github.io/";
function renderAdults() {
  const ext = (href, text, cls = "btn btn-secondary") => `<a href="${href}" target="_blank" rel="noopener noreferrer" class="${cls}">${text}</a>`;
  mainContainer.innerHTML = `
    <div class="about-container">
      <article class="about-article">
        <h1 id="adults-heading" class="about-h1" tabindex="-1">大人の方へ</h1>
        <p class="about-p">
          なんでポストは、中高生の「なんで？」に、親でも先生でもない地域の大人が返事を書く場所です。
          運営は「たいど」（山梨県韮崎市）。いっしょに続けてくれる方を探しています。
        </p>

        <h2 class="about-subtitle">返事を書く大人になる</h2>
        <p class="about-p">
          届いた問いを1つずつお送りします。答えを押しつけず「わたしはこう思う」で書いてもらえれば十分です。
          返事は、決まりと AI が確かめてから載せます。気になるものは運営が読みます。名前や連絡先は出しません。中高生と個別に連絡を取ることはありません。
        </p>

        <h2 class="about-subtitle">学校・地域の場で「問いの時間」</h2>
        <p class="about-p">
          授業や集まりで、中高生が問いを立て、地域の大人の返事を読む時間をつくれます。出張の問いコーナーもご相談ください。
        </p>

        <h2 class="about-subtitle">応援する会社として</h2>
        <p class="about-p">
          社員の方が返事を書く大人になる、活動を支える、といった関わり方があります。
          中高生に届く LINE で宣伝をすることはありません。
        </p>

        <h2 class="about-subtitle">運営 たいど について</h2>
        <p class="about-p">
          たいどは、組織づくり・広告企画の事業です。お店や会社の「たいど」を、聞く・考える・学ぶ・出すの4つの技術で整えます。
          なんでポストは、その地域での取り組みのひとつです。
        </p>

        <div class="receipt-actions" style="max-width:420px;margin-top:20px">
          ${ext(TAIDO_LINE, "たいど の公式LINE で相談する", "btn btn-line btn-block")}
          ${ext(TAIDO_SITE, "たいど のサイトを見る", "btn btn-secondary btn-block")}
        </div>
        <p class="about-p" style="font-size:0.8125rem;color:var(--color-body-muted);margin-top:12px">
          ※ 大人の方の窓口です。中高生の方は、問いは <a href="#ask">問いを書く</a> から、LINE は「なんでポスト」の公式LINE をどうぞ。
        </p>
      </article>
    </div>
  `;
  document.getElementById("adults-heading")?.focus();
}

/**
 * 8. なぜ問うの？ (#why)
 * 問うこと・「わからない」と言えることの意味を、中高生に向けて書いたページ。
 */
function renderWhy() {
  mainContainer.innerHTML = `
    <div class="about-container">
      <article class="about-article why-article">
        <h1 id="why-heading" class="about-h1" tabindex="-1">なぜ、問うの？</h1>
        <p class="why-lead">
          <span class="why-phrase">「わからない」と言えるのは、</span><span class="why-phrase">考えはじめた合図です。</span>
        </p>

        <h2 class="about-subtitle">いちばん賢いと言われた人は、「知らない」と言った</h2>
        <p class="about-p">
          2400年ほど前のギリシャに、ソクラテスという人がいました。
          あるとき神さまのお告げで「ソクラテスより賢い者はいない」と言われます。
          本人は「そんなはずはない」と思い、賢いと評判の人たちに会いに行って、話を聞いてまわりました。
        </p>
        <p class="about-p">
          わかったのは、こういうことでした。評判の人たちは、本当は知らないことまで「知っている」と思いこんでいる。
          自分は知らない。でも、知らないということは自覚している。
          ちがいはその一点だけで、それがお告げの意味なのかもしれない、と。
        </p>
        <p class="why-note">
          これは「無知の知」という言葉で知られています。最近の研究では「不知の自覚」、つまり
          「知らないことを、知らないと自覚していること」と呼ぶほうが正確だと言われています。
        </p>

        <h2 class="about-subtitle">「わからない」と言える人のほうが、のびていく</h2>
        <p class="about-p">
          自分の考えはまちがっているかもしれない、と認められること。心理学ではこれを
          「知的謙虚さ」と呼んで研究しています。そうした態度をもつ中高生ほど、学ぶ意欲が高く、
          考えのちがう人ともうまく話せる、という研究があります。
        </p>
        <p class="about-p">
          「わからない」は、負けでも恥でもありません。そこから先に進むための、入り口です。
        </p>

        <h2 class="about-subtitle">すぐに答えを出さなくていい</h2>
        <p class="about-p">
          「幸せってなに？」「ふつうってなんだろう？」。世の中には、すぐには答えの出ない問いがたくさんあります。
          答えが出ないまま、もやもやを抱えて考えつづける力のことを、「ネガティブ・ケイパビリティ」と呼ぶことがあります。
        </p>
        <p class="about-p">
          テストでは、早く正しい答えを出すことが求められます。でも人生で出会う問いの多くは、
          答えがひとつに決まりません。もやもやしたままでいいのです。それは、ちゃんと考えている証拠です。
        </p>

        <h2 class="about-subtitle">なぜ今、だれかと話すことが大事なの？</h2>
        <ul class="why-list">
          <li>
            <strong>似た意見ばかりが届きやすい。</strong>
            SNS や動画のおすすめは、あなたが好きそうなものを選んで見せてきます。
            気づかないうちに、自分とちがう考えにふれる機会が減っていきます。
          </li>
          <li>
            <strong>すぐに白黒がつけられやすい。</strong>
            ネットでは、正しいか、まちがっているか、敵か味方かで話が進みがちです。
            「どっちとも言えない」を言いにくい空気があります。
          </li>
          <li>
            <strong>年のちがう人と話す機会が少ない。</strong>
            家族と先生のほかに、ちがう人生を歩いてきた大人とじっくり話すことは、案外ありません。
          </li>
        </ul>
        <p class="about-p">
          だからこそ、自分とちがう人の考えにゆっくりふれる場所が必要です。
          相手を言い負かすためではなく、自分の見え方をふやすために。
        </p>

        <h2 class="about-subtitle">ここでやっていること</h2>
        <ol class="why-steps">
          <li>
            <span class="why-step-label">問う</span>
            気になっていること、もやもやしていることを、ひとことでも書いてみる。名前は出しません。
          </li>
          <li>
            <span class="why-step-label">応える</span>
            スタッフや地域の大人が、それぞれの経験から返事を書きます。正解を教えるためではなく、一緒に考えるための返事です。
          </li>
          <li>
            <span class="why-step-label">見え方がふえる</span>
            ひとつの問いに、いくつもの返事が並びます。どれを選んでも、どれも選ばなくてもかまいません。
          </li>
        </ol>
        <p class="about-p">
          大人も、全部わかっているわけではありません。返事に「わからない」と書くこともあります。
          それも、この場所の大事な返事のひとつです。
        </p>

        <div class="why-adult">
          <h2 class="why-adult-title">大人のあなたへ</h2>
          <p>
            中高生の問いには、答えを教えたくなるものも多いと思います。
            でもここでは、正解を渡すより、あなた自身がどう考えてきたかを書いてください。
            迷っていることは、迷っているままでかまいません。
            大人が「わからない」と言える姿は、それだけで、問うことの意味を伝えます。
          </p>
        </div>

        <h2 class="about-subtitle">もっと知りたい人へ</h2>
        <ul class="why-books">
          <li>梶谷真司『問うとはどういうことか　人間的に生きるための思考のレッスン』（大和書房）</li>
          <li>梶谷真司『考えるとはどういうことか　0歳から100歳までの哲学入門』（幻冬舎新書）</li>
          <li>プラトン『ソクラテスの弁明』（光文社古典新訳文庫ほか）</li>
          <li>帚木蓬生『ネガティブ・ケイパビリティ　答えの出ない事態に耐える力』（朝日選書）</li>
        </ul>

        <div class="why-cta">
          <a href="#ask" class="btn btn-primary">問いを書いてみる</a>
          <a href="#home" class="btn btn-secondary">みんなの問いを読む</a>
        </div>
      </article>
    </div>
  `;

  const h1 = document.getElementById("why-heading");
  if (h1) h1.focus();
}

/* ==========================================================================
   モーダルダイアログ制御
   ========================================================================== */

function openRemoveDialog(questionId) {
  const localQuestions = loadMyQuestions(localStorage);
  const q = localQuestions.find(item => item.id === questionId);
  if (!q) return;

  pendingRemoveQuestionId = questionId;
  dialogTitle.textContent = "端末の履歴から消しますか？";
  dialogDesc.textContent = `「${truncateForDisplay(q.body, 30)}」をお使いのブラウザの履歴から削除します。`;

  if (typeof appDialog.showModal === "function") {
    appDialog.showModal();
  } else {
    appDialog.setAttribute("open", "");
  }
}

function closeRemoveDialog() {
  pendingRemoveQuestionId = null;
  if (typeof appDialog.close === "function") {
    appDialog.close();
  } else {
    appDialog.removeAttribute("open");
  }
}

dialogCancelBtn.addEventListener("click", closeRemoveDialog);

dialogConfirmBtn.addEventListener("click", () => {
  if (pendingRemoveQuestionId) {
    removeMyQuestion(localStorage, pendingRemoveQuestionId);
    closeRemoveDialog();
    updateNavigation("inbox");
    renderInbox();
    announce("端末の履歴から削除しました。");
  }
});

appDialog.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeRemoveDialog();
});

/**
 * 5-3. スマホに知らせてもらう (#notify)
 * 機種ごとに「ホーム画面に置く → ホーム画面から開く → 通知を許可」の3枚。下に、いまの状態と「通知を受け取る」。
 * iPhone はホーム画面のアプリと Safari で保存場所が分かれるので、Safari で出した問いは「引き継ぎの番号」で結ぶ（push.mjs・supabase/web-push.sql）
 */
/**
 * 引き継ぎの番号を出す（iPhone の Safari）。#notify と #app で使う
 * @param {(e: unknown) => void} fail
 * @param {string} [where] 番号を入れる場所の案内
 */
function bindHandoffMake(fail, where = "ホーム画面の「なんでポスト」を開き、この画面で入れてください。") {
  document.getElementById("btn-handoff-make")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const codeOut = document.getElementById("handoff-code");
    btn.disabled = true;
    try {
      const r = await makePushHandoff();
      codeOut.innerHTML = `<span class="notify-code-num">${escapeHtml(formatHandoffCode(r.code))}</span>
        <span class="notify-text">15分だけ使えます。${escapeHtml(where)}</span>`;
      codeOut.hidden = false;
      btn.textContent = "番号を出し直す";
    } catch (err) {
      fail(err);
    } finally {
      btn.disabled = false;
    }
  });
}

/**
 * アプリにする (#app)
 * ホーム画面に置いてアイコンから開けば、答える欄・今日の問い・ノート・通知が使える（push.mjs の isStandalone）。
 * 旗（PUSH_PUBLIC）に関係なく、だれにでも出す（2026-11-04 本人「アプリを作るように導線整えたい」）。
 * LINE などの中のブラウザでは置けないので、先にいつものブラウザで開き直してもらう
 */
let appPlatform = null;

function renderApp() {
  const ua = navigator.userAgent;
  if (isStandalone(window)) {
    mainContainer.innerHTML = `
      <div class="inbox-container"><div class="card p-lg text-center">
        <h1 id="app-heading" tabindex="-1" class="inbox-h1">アプリで開いています</h1>
        <p>あとは通知を許可するだけ。返事や問いが届いたら、スマホに知らせます。</p>
        <div style="margin-top: 1rem;"><a href="#notify" class="btn btn-primary">通知の画面へ</a></div>
      </div></div>`;
    document.getElementById("app-heading")?.focus();
    return;
  }
  // 「置けます」の合図が来ているのは Chrome なので、Android の手順を先に出す
  const platform = appPlatform ?? (installPrompt ? "android" : platformOf(ua));
  const steps = INSTALL_STEPS[platform];
  const inApp = isInAppBrowser(ua);
  const ios = isIos(ua, navigator.maxTouchPoints);
  let hasLocal = false;
  try { hasLocal = loadMyQuestions(localStorage).length > 0 || hasNotes(safeStorage); } catch { /* 使えない */ }
  const browser = platform === "android" ? "Chrome" : "Safari";
  const here = externalUrl(`${location.origin}${location.pathname}#app`);
  // Android の Chrome が「置けます」と合図していれば、メニューを探さずに1押しで置ける
  const oneTap = Boolean(installPrompt) && !inApp;
  // 引き継ぎの番号（iPhone の Safari と、LINE などの中の画面）。中の画面では、外のブラウザで開く前に出してもらうので上に置く
  const handoffBox = (ios || inApp) && hasLocal ? `
      <section class="inbox-card notify-box" aria-labelledby="handoff-title">
        <h2 id="handoff-title" class="notify-step-title">${inApp ? "まず、ここで書いた問いと答えを引き継ぐ" : "ここで書いた問いと答えを、アプリに引き継ぐ"}</h2>
        <p class="notify-text">${inApp ? "ホーム画面のアプリは、LINE などの中の画面とは別の場所に記録します。" : "iPhone のホーム画面のアプリは、Safari とは別の場所に記録します。"}ここで番号を出し、アプリを開いて最初に出る「スマホに知らせてもらう」の画面で入れると、ここで書いた問いへの返事も、答えを書いたノートも、アプリに届きます。</p>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-handoff-make">引き継ぎの番号を出す</button>
        <p class="notify-code" id="handoff-code" role="status" hidden></p>
        <p class="notify-error" id="app-out" role="alert"></p>
      </section>` : "";

  mainContainer.innerHTML = `
    <div class="inbox-container">
      <div class="inbox-header">
        <h1 id="app-heading" class="inbox-h1" tabindex="-1">知らせを受け取る</h1>
        <p class="inbox-desc">ホーム画面に「なんでポスト」を置くと、スマホに知らせが届きます。読む・書く・答えるは、置かなくてもこのままできます。お金も、名前やメールアドレスもいりません。</p>
      </div>

      <ul class="app-can">
        <li>あなたの問いに、返事が届いたとき</li>
        <li>あなたの答えがサイトに載ったとき・反応が届いたとき</li>
        <li>今日の問いが届いたとき（毎日・週1から選べる）</li>
      </ul>

      ${oneTap ? `
      <section class="inbox-card notify-box" aria-labelledby="app-onetap-title">
        <h2 id="app-onetap-title" class="notify-step-title">ここから置ける</h2>
        <button type="button" class="btn btn-primary btn-block" id="btn-install">ホーム画面に置く</button>
        <p class="notify-text">置いたら、ホーム画面の「なんでポスト」から開いて「通知を受け取る」を押します。</p>
      </section>` : ""}

      ${inApp ? handoffBox : ""}

      ${inApp ? `
      <section class="inbox-card notify-box" aria-labelledby="app-external-title">
        <h2 id="app-external-title" class="notify-step-title">${handoffBox ? `つぎに ${browser} で開く` : `まず ${browser} で開く`}</h2>
        <p class="notify-text">LINE などのアプリの中では、ホーム画面に置けません。${browser} で開き直してから、下の手順へ。</p>
        <a href="${escapeHtml(here)}" class="btn btn-primary btn-block">${browser} で開く</a>
        <p class="notify-text">開かないときは、画面の右上（または右下）のメニューから「ブラウザで開く」を選んでください。</p>
      </section>` : ""}

      <div class="notify-platforms" role="group" aria-label="使っている機種">
        ${PLATFORMS.map(p => `<button type="button" class="chip-btn ${p === platform ? "active" : ""}" data-platform="${p}" aria-pressed="${p === platform}">${PLATFORM_LABELS[p]}</button>`).join("")}
      </div>

      <ol class="notify-steps">
        ${steps.map((s, i) => `
          <li class="inbox-card notify-step">
            <img src="${s.img}" alt="" width="96" height="115">
            <div>
              <span class="notify-step-num">${i + 1} / ${steps.length}</span>
              <h2 class="notify-step-title">${s.title}</h2>
              <p class="notify-text">${s.text}</p>
            </div>
          </li>`).join("")}
      </ol>

      ${inApp ? "" : handoffBox}

      <p class="notify-note"><a href="#home">みんなの問いへ</a></p>
    </div>
  `;
  document.getElementById("app-heading")?.focus();

  mainContainer.querySelectorAll("[data-platform]").forEach(btn => {
    btn.addEventListener("click", () => {
      appPlatform = btn.getAttribute("data-platform");
      renderApp();
    });
  });
  // 1押しで置く（Android の Chrome）。合図は1回しか使えないので、押したら捨てる
  document.getElementById("btn-install")?.addEventListener("click", async (e) => {
    const prompt = installPrompt;
    if (!prompt) return;
    e.currentTarget.disabled = true;
    installPrompt = null;
    try {
      await prompt.prompt();
      await prompt.userChoice;
    } catch (err) {
      console.error(err);
    }
    if (currentRenderedRoute === "app") renderApp();
  });
  bindHandoffMake((e) => {
    console.error(e);
    const out = document.getElementById("app-out");
    if (out) out.textContent = "うまくいきませんでした。少し待ってから、もう一度押してください。";
  }, "ホーム画面の「なんでポスト」を開き、「スマホに知らせてもらう」の画面で入れてください。");
}

const PUSH_QUESTIONS_KEY = "toi.push_questions";
let notifyPlatform = null;

function wantsQuestionNotices() {
  try { return localStorage.getItem(PUSH_QUESTIONS_KEY) !== "0"; } catch { return true; }
}

async function renderNotify() {
  if (!pushOn) { renderApp(); return; }   // ブラウザで開いた人には、アプリにする案内を出す
  if (!isConfigured()) {
    mainContainer.innerHTML = `
      <div class="inbox-container"><div class="card p-lg text-center">
        <h1 id="notify-heading" tabindex="-1" class="inbox-h1">スマホに知らせてもらう</h1>
        <p>いまは準備中です。返事は「自分への返事」で読めます。</p>
        <div style="margin-top: 1rem;"><a href="#inbox" class="btn btn-primary">自分への返事へ</a></div>
      </div></div>
    `;
    document.getElementById("notify-heading")?.focus();
    return;
  }

  const win = window;
  const platform = notifyPlatform ?? platformOf(navigator.userAgent);
  const ios = isIos(navigator.userAgent, navigator.maxTouchPoints);
  const standalone = isStandalone(win);
  const publicKey = await pushPublicKey();
  const st = await pushState({ win, publicKey });
  const steps = TUTORIAL[platform];
  const hasLocal = loadMyQuestions(localStorage).length > 0;
  const wantQuestions = wantsQuestionNotices();

  // 引き継ぎ（iPhone だけ）: Safari では番号を出す、ホーム画面のアプリでは番号を入れる
  let handoffHtml = "";
  if (ios && !standalone && hasLocal) {
    handoffHtml = `
      <section class="inbox-card notify-box" aria-labelledby="handoff-title">
        <h2 id="handoff-title" class="notify-step-title">Safari で出した問いを、ホーム画面のアプリに引き継ぐ</h2>
        <p class="notify-text">ホーム画面のアプリは、Safari とは別の場所に記録します。Safari で出した問いの返事もアプリに知らせるには、ここで番号を出し、アプリを開いて入れてください。</p>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-handoff-make">引き継ぎの番号を出す</button>
        <p class="notify-code" id="handoff-code" role="status" hidden></p>
      </section>`;
  } else if (standalone) {
    handoffHtml = `
      <section class="inbox-card notify-box" aria-labelledby="handoff-title">
        <h2 id="handoff-title" class="notify-step-title">アプリにする前に書いた問いや答えがあるとき</h2>
        <p class="notify-text">書いたときの画面（Safari や LINE の中）の「なんでポスト」で「知らせを受け取る」を開き、「引き継ぎの番号を出す」を押して、出た8けたの番号をここに入れてください。</p>
        <form id="handoff-form" class="notify-handoff-form" novalidate>
          <label for="handoff-input" class="form-label">引き継ぎの番号（8けた）</label>
          <div class="notify-handoff-row">
            <input id="handoff-input" class="form-input" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="12">
            <button type="submit" class="btn btn-secondary btn-sm">引き継ぐ</button>
          </div>
        </form>
        <p class="notify-text" id="handoff-out" role="status"></p>
      </section>`;
  }

  // 置く手順は、まだホーム画面のアプリで開いていない人にだけ見せる（アプリで開いた人には、許可のボタンをいちばん上に）
  const stepsHtml = `
      <div class="notify-platforms" role="group" aria-label="使っている機種">
        ${PLATFORMS.map(p => `<button type="button" class="chip-btn ${p === platform ? "active" : ""}" data-platform="${p}" aria-pressed="${p === platform}">${PLATFORM_LABELS[p]}</button>`).join("")}
      </div>

      <ol class="notify-steps">
        ${steps.map((s, i) => `
          <li class="inbox-card notify-step">
            <img src="${s.img}" alt="" width="96" height="115">
            <div>
              <span class="notify-step-num">${i + 1} / ${steps.length}</span>
              <h2 class="notify-step-title">${s.title}</h2>
              <p class="notify-text">${s.text}</p>
            </div>
          </li>`).join("")}
      </ol>`;

  mainContainer.innerHTML = `
    <div class="inbox-container">
      <div class="inbox-header">
        <h1 id="notify-heading" class="inbox-h1" tabindex="-1">スマホに知らせてもらう</h1>
        <p class="inbox-desc">${standalone ? "通知を許可すると" : "ホーム画面に「なんでポスト」を置くと"}、あなたの問いに返事が届いたとき、問いが届いたとき、あなたの答えがサイトに載ったときに、スマホに知らせます。
          通知に問いの中身や名前は出ません。名前やメールアドレスを入れる必要もありません。</p>
      </div>

      ${standalone ? "" : stepsHtml}

      ${standalone ? "" : handoffHtml}

      <section class="inbox-card notify-box" aria-live="polite">
        ${STATE_TEXT[st] ? `<p class="notify-state" role="status">${STATE_TEXT[st]}</p>` : ""}
        ${st === "off" || st === "on" ? `
          <label class="checkbox-agree-label">
            <input type="checkbox" class="checkbox-agree-input" id="notify-questions" ${wantQuestions ? "checked" : ""}>
            問いが届いたときも知らせる（新しい問い・今日の問い。1日1回まで・夜7時ごろ）
          </label>` : ""}
        ${st === "off" ? `<button type="button" class="btn btn-primary btn-block" id="btn-push-on">通知を受け取る</button>` : ""}
        ${st === "on" ? `<button type="button" class="btn btn-outline btn-sm" id="btn-push-off">通知をやめる</button>` : ""}
        <p class="notify-error" id="notify-out" role="alert"></p>
      </section>

      ${standalone ? handoffHtml : ""}

      <p class="notify-note">夜9時から朝7時のあいだは鳴らしません（朝7時ごろに届きます）。</p>
      <p class="notify-note"><a href="#inbox">自分への返事へ</a></p>
    </div>
  `;
  document.getElementById("notify-heading")?.focus();

  const out = document.getElementById("notify-out");
  const fail = (e) => {
    console.error(e);
    out.textContent = "うまくいきませんでした。少し待ってから、もう一度押してください。";
  };

  mainContainer.querySelectorAll("[data-platform]").forEach(btn => {
    btn.addEventListener("click", () => {
      notifyPlatform = btn.getAttribute("data-platform");
      renderNotify();
    });
  });

  const questionsBox = document.getElementById("notify-questions");
  questionsBox?.addEventListener("change", async () => {
    try { localStorage.setItem(PUSH_QUESTIONS_KEY, questionsBox.checked ? "1" : "0"); } catch { /* 使えない */ }
    if (st !== "on") return;
    try {
      await setQuestions({ win, save: savePush, questions: questionsBox.checked });
      announce(questionsBox.checked ? "新しい問いの知らせも届きます" : "新しい問いの知らせは届きません");
    } catch (e) {
      fail(e);
    }
  });

  // iPhone は、ボタンの操作の中で許可を聞く（turnOn の最初で requestPermission）
  document.getElementById("btn-push-on")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      await turnOn({ win, publicKey, save: savePush, questions: questionsBox ? questionsBox.checked : true });
      await renderNotify();
      announce("この端末に通知が届きます");
    } catch (err) {
      btn.disabled = false;
      fail(err);
    }
  });

  document.getElementById("btn-push-off")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      await turnOff({ win, remove: deletePush });
      await renderNotify();
      announce("通知をやめました");
    } catch (err) {
      btn.disabled = false;
      fail(err);
    }
  });

  bindHandoffMake(fail);

  document.getElementById("handoff-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = document.getElementById("handoff-input");
    const msg = document.getElementById("handoff-out");
    if (!isHandoffCode(input.value)) {
      msg.textContent = "8けたの数字を入れてください。";
      return;
    }
    const submitBtn = e.currentTarget.querySelector("button[type=submit]");
    submitBtn.disabled = true;
    try {
      const r = await takePushHandoff(input.value);
      if (!r?.ok) {
        msg.textContent = HANDOFF_REASON_TEXT[r?.reason] || HANDOFF_REASON_TEXT.code;
        return;
      }
      const localIds = new Set(loadMyQuestions(localStorage).map(q => q.id));
      let added = 0;
      for (const q of r.questions || []) {
        if (localIds.has(q.id)) continue;
        saveMyQuestion(localStorage, {
          id: q.id, body: q.body, nickname: q.nickname || "", theme_id: q.theme_id,
          theme_label: q.theme_label, created_at: q.created_at
        });
        added++;
      }
      input.value = "";
      msg.textContent = `引き継ぎました（問い ${added} 件）。Safari で書いた問いへの返事も、答えを書いたノートも、このアプリに届きます。`;
      updateNavigation("notify");
    } catch (err) {
      console.error(err);
      msg.textContent = "うまくいきませんでした。少し待ってから、もう一度入れてください。";
    } finally {
      submitBtn.disabled = false;
    }
  });
}

/* ==========================================================================
   運営の確認 (#staff)。supabase/staff-review.sql・js/staff.mjs
   運営の端末だけが承認待ちを読める。ほかの端末には登録コードの画面だけ（投稿した人の見た目は変わらない）
   ========================================================================== */

let staffToken = null;     // この端末の印（localStorage。DB はハッシュだけ）
let staffReview = null;    // 1枚ずつの状態（staff.mjs の createReview）
let staffPending = 0;      // 承認待ちの数（DB の数。一覧は200件まで）
let staffMeta = { number: "", getsNotice: false };
let staffPollTimer = null;

function stopStaffPoll() {
  if (staffPollTimer) {
    clearTimeout(staffPollTimer);
    staffPollTimer = null;
  }
}

/** ヘッダーの「承認」（運営の端末だけ）。n が null なら外す */
function setStaffPill(n) {
  let pill = document.getElementById("staff-pill");
  if (n === null || n === undefined) {
    pill?.remove();
    return;
  }
  if (!pill) {
    const header = document.querySelector(".header-container");
    if (!header) return;
    pill = document.createElement("a");
    pill.id = "staff-pill";
    pill.href = "#staff";
    pill.className = "staff-pill";
    header.insertBefore(pill, header.querySelector(".desktop-nav"));
  }
  const badge = badgeText(n);
  pill.innerHTML = `承認${badge ? `<span class="staff-pill-count">${badge}</span>` : ""}`;
  pill.setAttribute("aria-label", badge ? `運営の確認（承認待ち ${badge} 件）` : "運営の確認（承認待ちはありません）");
}

/** 起動時: この端末が運営の端末なら、ヘッダーに「承認」を出す（印を持っている端末だけ問い合わせる） */
async function setupStaffPill() {
  if (!isConfigured()) return;
  const token = loadStaffToken(safeStorage);
  if (!token) return;
  try {
    const st = await staffStatus(token);
    setStaffPill(st?.staff ? st.pending : null);
  } catch (e) {
    console.error(e);
  }
}

function staffMessageHtml(title, text, { retry = false } = {}) {
  return `
    <div class="inbox-container staff-container"><div class="card p-lg text-center">
      <h1 id="staff-heading" tabindex="-1" class="inbox-h1">${escapeHtml(title)}</h1>
      <p>${escapeHtml(text)}</p>
      <div style="margin-top: 1rem;">${retry ? `<button type="button" class="btn btn-primary" id="btn-staff-retry">もう一度</button>` : `<a href="#home" class="btn btn-primary">みんなの問いへ</a>`}</div>
    </div></div>`;
}

function showStaffMessage(title, text, { retry = false } = {}) {
  mainContainer.innerHTML = staffMessageHtml(title, text, { retry });
  document.getElementById("btn-staff-retry")?.addEventListener("click", () => renderStaff());
  document.getElementById("staff-heading")?.focus();
}

const STAFF_LOADING = `<div class="inbox-container"><div class="card p-lg text-center"><p style="color: var(--color-body-muted);">読み込み中...</p></div></div>`;

async function renderStaff() {
  stopStaffPoll();
  if (!isConfigured()) {
    showStaffMessage("運営の確認", "いまは準備中です。");
    return;
  }
  mainContainer.innerHTML = STAFF_LOADING;
  staffToken = loadStaffToken(safeStorage, { create: true });
  if (!staffToken) {
    showStaffMessage("運営の確認", STAFF_REASON_TEXT.storage);
    return;
  }
  let st = null;
  try {
    st = await staffStatus(staffToken);
  } catch (e) {
    console.error(e);
  }
  if (currentRenderedRoute !== "staff") return;
  if (!st) {
    showStaffMessage("運営の確認", STAFF_REASON_TEXT.failed, { retry: true });
    return;
  }
  if (st.staff) {
    // 運営の端末は通知の試しの端末にもする（#notify で「承認待ち」の知らせを受け取れるように）
    try { safeStorage?.setItem(PUSH_TEST_KEY, "1"); } catch { /* 使えない */ }
    staffMeta = { number: st.number || "", getsNotice: Boolean(st.gets_notice) };
    setStaffPill(st.pending);
    await loadStaffQueue();
    return;
  }
  setStaffPill(null);
  await renderStaffPair();
}

/** 登録コードの画面（運営の端末でないとき）。本人が SQL Editor で toi_staff_pair を流すと、ひとりでに切り替わる */
async function renderStaffPair() {
  let r = null;
  try {
    r = await staffPairStart(staffToken);
  } catch (e) {
    console.error(e);
  }
  if (currentRenderedRoute !== "staff") return;
  if (r?.staff) {
    await renderStaff();
    return;
  }
  if (!r?.ok || !r.code) {
    showStaffMessage("運営の端末にする", STAFF_REASON_TEXT[r?.reason] ?? STAFF_REASON_TEXT.failed, { retry: true });
    return;
  }
  const code = r.code;
  const sql = pairSql(code);
  mainContainer.innerHTML = `
    <div class="inbox-container staff-container">
      <div class="inbox-header">
        <h1 id="staff-heading" class="inbox-h1" tabindex="-1">運営の端末にする</h1>
        <p class="inbox-desc">ここは運営（たいど）の人だけが使う画面です。登録した端末で、承認待ちの問いと返事を確かめられます。</p>
      </div>
      <section class="inbox-card staff-pair" aria-labelledby="staff-pair-label">
        <p class="staff-pair-label" id="staff-pair-label">この端末の登録コード（${escapeHtml(untilText(r.expires_at))}）</p>
        <p class="staff-pair-code" aria-label="登録コード ${escapeHtml(code.split("").join(" "))}">${escapeHtml(formatPairCode(code))}</p>
        <ol class="staff-steps">
          <li>パソコンなどで Supabase のダッシュボードにログインし、SQL Editor を開く</li>
          <li>次の1行を貼って「Run」
            <pre class="staff-sql"><code>${escapeHtml(sql)}</code></pre>
            <button type="button" class="btn btn-secondary btn-sm" id="btn-staff-copy">1行をコピー</button>
          </li>
          <li>この画面が、ひとりでに「承認待ち」に切り替わります</li>
        </ol>
        <p class="notify-text staff-pair-state" id="staff-pair-state" role="status">登録を待っています…</p>
        <button type="button" class="btn btn-secondary btn-block" id="btn-staff-check">登録できたか確かめる</button>
      </section>
      <p class="notify-note">iPhone は、ホーム画面のアイコンから開いた画面で登録してください（Safari とは別の端末として扱われます）。</p>
      <p class="notify-note">コードは10分で切れます。切れたら開き直すと、新しいコードが出ます。</p>
    </div>
  `;
  document.getElementById("staff-heading")?.focus();

  document.getElementById("btn-staff-copy")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    try {
      await navigator.clipboard.writeText(sql);
      btn.textContent = "コピーしました";
    } catch {
      btn.textContent = "長押しで選んでコピーしてください";
    }
  });

  const expires = new Date(r.expires_at).getTime();
  const stateEl = document.getElementById("staff-pair-state");
  const checkBtn = document.getElementById("btn-staff-check");
  const check = async ({ manual = false } = {}) => {
    stopStaffPoll();
    if (currentRenderedRoute !== "staff" || !stateEl?.isConnected) return;
    if (Date.now() > expires) {
      stateEl.textContent = "コードが切れました。";
      if (checkBtn) checkBtn.textContent = "新しいコードを出す";
      return;
    }
    let s = null;
    try {
      s = await staffStatus(staffToken);
    } catch (err) {
      console.error(err);
    }
    if (currentRenderedRoute !== "staff" || !stateEl.isConnected) return;
    if (s?.staff) {
      announce("この端末を運営の端末にしました。");
      await renderStaff();
      return;
    }
    if (manual) stateEl.textContent = "まだ登録されていません。SQL Editor で1行を流したか、確かめてください。";
    staffPollTimer = setTimeout(() => check(), 4000);
  };
  checkBtn?.addEventListener("click", () => {
    if (Date.now() > expires) renderStaff();
    else check({ manual: true });
  });
  staffPollTimer = setTimeout(() => check(), 4000);
}

async function loadStaffQueue() {
  mainContainer.innerHTML = STAFF_LOADING;
  let q = null;
  try {
    q = await staffQueue(staffToken);
  } catch (e) {
    console.error(e);
    if (String(e?.message || "").includes("not_staff")) {
      setStaffPill(null);
      await renderStaffPair();
      return;
    }
  }
  if (currentRenderedRoute !== "staff") return;
  if (!q) {
    showStaffMessage("承認待ち", STAFF_REASON_TEXT.failed, { retry: true });
    return;
  }
  staffReview = createReview(q.items || []);
  staffPending = Number(q.pending) || 0;
  drawStaffCard();
}

function staffCardHtml(item) {
  const chips = flagChips(item.flags);
  const isAnswer = item.kind === "answer";
  const sos = Array.isArray(item.flags) && item.flags.includes("sos");
  return `
    <article class="staff-card" aria-labelledby="staff-card-body">
      <div class="staff-card-top">
        <span class="staff-kind staff-kind--${isAnswer ? "answer" : "question"}">${isAnswer ? "返事" : "問い"}</span>
        <span class="staff-meta">${escapeHtml(postedText(item.created_at))}・${escapeHtml(originText(item))}</span>
      </div>
      <ul class="staff-flags" aria-label="下読みの見立て">
        ${chips.map(c => `<li class="staff-flag staff-flag--${c.tone}"${c.hint ? ` title="${escapeHtml(c.hint)}"` : ""}>${escapeHtml(c.label)}</li>`).join("")}
      </ul>
      ${isAnswer ? `
        <div class="staff-target">
          <p class="staff-target-label">この問いへの返事${item.question_approved ? "" : '<span class="staff-target-pending">問いはまだ確認中</span>'}</p>
          <p class="staff-target-body">${escapeHtml(item.question_body)}</p>
        </div>` : ""}
      <p class="staff-body" id="staff-card-body">${escapeHtml(item.body)}</p>
      <p class="staff-sub">${isAnswer
        ? `立場：${escapeHtml(item.role_label || "立場なし")}${item.ai_assisted ? "・AI と一緒に考えた" : ""}`
        : `ニックネーム：${escapeHtml(item.nickname || "なし（だれか）")}・ジャンル：${escapeHtml(item.theme_label || "なし")}`}</p>
      ${sos ? `<p class="staff-note staff-note--sos">${escapeHtml(FLAG_INFO.sos.hint)}。</p>` : ""}
      ${isAnswer && !item.question_approved ? `<p class="staff-note">載せても、問いが載るまではサイトに出ません。</p>` : ""}
    </article>`;
}

function drawStaffCard({ focus = "heading" } = {}) {
  const r = staffReview;
  const item = currentItem(r);
  setStaffPill(staffPending);
  const left = remaining(r);
  mainContainer.innerHTML = `
    <div class="inbox-container staff-container">
      <div class="inbox-header staff-header">
        <h1 id="staff-heading" class="inbox-h1" tabindex="-1">承認待ち</h1>
        <p class="inbox-desc">${staffPending > 0 ? `${staffPending} 件。古い順に1枚ずつ。載せるのは人です。` : "載せるのは人です。"}</p>
      </div>

      ${staffMeta.getsNotice ? "" : `<p class="notify-note staff-notice"><a href="./?pushtest#notify">この端末に「承認待ち」の知らせを届ける（7:30・19:30）→</a></p>`}

      ${r.last ? `
        <p class="staff-undo" role="status">載せないにしました。<button type="button" class="staff-link-btn" id="btn-staff-undo">取り消す</button></p>` : ""}

      ${item ? `
        ${staffCardHtml(item)}
        <div class="staff-actions" role="group" aria-label="この${item.kind === "answer" ? "返事" : "問い"}をどうするか">
          <button type="button" class="btn btn-primary staff-btn" data-staff-act="approve">載せる</button>
          <button type="button" class="btn btn-secondary staff-btn" data-staff-act="hold">保留</button>
          <button type="button" class="btn staff-btn staff-btn-reject" data-staff-act="reject">載せない</button>
        </div>
        <p class="staff-progress">この1枚を入れて、あと ${left} 件${r.held.length ? `（保留 ${r.held.length} 件）` : ""}</p>
        <p class="notify-error" id="staff-out" role="alert"></p>
      ` : r.held.length ? `
        <div class="card staff-empty">
          <p class="staff-empty-title">保留が ${r.held.length} 件あります</p>
          <p class="notify-text">保留はそのまま残ります。次に開いたときも並びます。</p>
          <button type="button" class="btn btn-primary btn-block" id="btn-staff-held">保留をもう一度見る</button>
          <button type="button" class="btn btn-secondary btn-block" id="btn-staff-reload">読み込み直す</button>
        </div>
      ` : `
        <div class="card staff-empty">
          <p class="staff-empty-title">承認待ちはありません</p>
          <button type="button" class="btn btn-secondary btn-block" id="btn-staff-reload">読み込み直す</button>
        </div>
      `}

      <details class="staff-device">
        <summary>この端末について</summary>
        <p class="notify-text">運営の端末（番号 ${escapeHtml(staffMeta.number)}）。外すと、この端末では承認待ちを読めなくなります。</p>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-staff-leave">この端末を運営の端末から外す</button>
      </details>
    </div>
  `;
  const target = focus === "card" && item ? document.getElementById("staff-card-body") : document.getElementById("staff-heading");
  if (target && !target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
  target?.focus();

  mainContainer.querySelectorAll("[data-staff-act]").forEach(btn => {
    btn.addEventListener("click", () => staffAct(btn.dataset.staffAct));
  });
  document.getElementById("btn-staff-undo")?.addEventListener("click", () => staffAct("restore"));
  document.getElementById("btn-staff-held")?.addEventListener("click", () => {
    staffReview = reviewHeld(staffReview);
    drawStaffCard({ focus: "card" });
  });
  document.getElementById("btn-staff-reload")?.addEventListener("click", () => loadStaffQueue());
  document.getElementById("btn-staff-leave")?.addEventListener("click", async () => {
    if (!window.confirm("この端末を運営の端末から外しますか？")) return;
    try {
      await staffLeave(staffToken);
    } catch (e) {
      console.error(e);
    }
    forgetStaffToken(safeStorage);
    setStaffPill(null);
    announce("この端末を運営の端末から外しました。");
    await renderStaff();
  });
}

const STAFF_DONE_TEXT = { approve: "載せました。", hold: "保留にしました。", reject: "載せないにしました。", restore: "取り消しました。" };

async function staffAct(action) {
  const target = action === "restore" ? staffReview.last : currentItem(staffReview);
  if (!target) return;
  mainContainer.querySelectorAll("[data-staff-act], #btn-staff-undo").forEach(b => { b.disabled = true; });
  try {
    if (action !== "hold") {
      // 保留は DB を変えない（そのまま残す）。ほかは運営の関数（staff_decide）だけが変える
      const res = await staffDecide(staffToken, target.kind, target.id, action);
      if (Number.isFinite(res?.pending)) staffPending = res.pending;
    }
    staffReview = advance(staffReview, action);
    announce(STAFF_DONE_TEXT[action] ?? "");
    drawStaffCard({ focus: "card" });
  } catch (e) {
    console.error(e);
    if (String(e?.message || "").includes("not_staff")) {
      setStaffPill(null);
      await renderStaff();
      return;
    }
    mainContainer.querySelectorAll("[data-staff-act], #btn-staff-undo").forEach(b => { b.disabled = false; });
    const out = document.getElementById("staff-out");
    if (out) out.textContent = "うまく送れませんでした。少し待ってから、もう一度押してください。";
  }
}

/* ==========================================================================
   ルーター (Hash Routing)
   ========================================================================== */

async function handleRouting() {
  const rawHash = window.location.hash.replace(/^#\/?/, "");
  const resolution = resolveRoute(window.location.hash);

  if (resolution.type === "skip") {
    if (!currentRenderedRoute) {
      renderHome(false);
      currentRenderedRoute = "home";
    }
    const target = document.getElementById(resolution.path) || mainContainer;
    if (target) {
      if (!target.hasAttribute("tabindex")) {
        target.setAttribute("tabindex", "-1");
      }
      target.focus();
      if (target !== mainContainer) {
        target.scrollIntoView({ behavior: "smooth" });
      }
    }
    return;
  }

  currentRenderedRoute = resolution.path;
  updateNavigation(rawHash || "home");
  if (resolution.path !== "staff") stopStaffPoll();

  if (resolution.type === "route") {
    if (resolution.path === "home") {
      renderHome();
    } else if (resolution.path === "ask") {
      if (resolution.paramId === "confirm") {
        renderConfirm();
      } else {
        renderAsk();
      }
    } else if (resolution.path === "receipt") {
      renderReceipt(resolution.paramId);
    } else if (resolution.path === "inbox") {
      await renderInbox();
    } else if (resolution.path === "notes") {
      await renderNotes();
    } else if (resolution.path === "notify") {
      await renderNotify();
    } else if (resolution.path === "today") {
      prefsDraft = null;
      await renderToday();
    } else if (resolution.path === "app") {
      renderApp();
    } else if (resolution.path === "me") {
      renderMe();
    } else if (resolution.path === "staff") {
      await renderStaff();
    } else if (resolution.path === "question") {
      await renderDetail(resolution.paramId);
    } else if (resolution.path === "about") {
      renderAbout();
    } else if (resolution.path === "adults") {
      renderAdults();
    } else if (resolution.path === "why") {
      renderWhy();
    }
  } else {
    // 404
    mainContainer.innerHTML = `
      <div class="card p-lg text-center" style="max-width: 500px; margin: 2rem auto;">
        <h2>ページが見つかりません</h2>
        <p>指定されたURLは存在しないか、移動した可能性があります。</p>
        <div style="margin-top: 1rem;"><a href="#home" class="btn btn-primary">トップへ戻る</a></div>
      </div>
    `;
    const heading = mainContainer.querySelector("h2");
    if (heading) {
      heading.setAttribute("tabindex", "-1");
      heading.focus();
    }
  }
}

// スキップリンク
const skipLink = document.querySelector(".skip-link");
if (skipLink) {
  skipLink.addEventListener("click", (e) => {
    e.preventDefault();
    if (mainContainer) {
      mainContainer.focus();
    }
  });
}

// 初期化と起動
window.addEventListener("hashchange", handleRouting);

function renderFooterLinks() {
  const container = document.querySelector(".footer-links");
  if (!container) return;
  for (const l of activeSiteLinks()) {
    if (container.querySelector(`a[href="${l.url}"]`)) continue;
    const a = document.createElement("a");
    a.href = l.url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.className = "footer-link external-link";
    a.textContent = l.label;
    container.appendChild(a);
  }
  if (false && !pushOn && !container.querySelector('a[href="#app"]')) {   // 2026-11-14: 「じぶん」（#me）に移した
    const a = document.createElement("a");
    a.href = "#app";
    a.className = "footer-link";
    a.textContent = "知らせを受け取る（アプリにする）";
    container.insertBefore(a, container.querySelector('a[href="#inbox"]')?.nextSibling ?? null);
  }
  if (false && pushOn && !container.querySelector('a[href="#notify"]')) {
    const a = document.createElement("a");
    a.href = "#notify";
    a.className = "footer-link";
    a.textContent = "スマホに知らせてもらう";
    container.insertBefore(a, container.querySelector('a[href="#inbox"]')?.nextSibling ?? null);
  }
}

async function boot() {
  renderFooterLinks();
  // LINE から来た直後（liff.state・code つき）は、先に LIFF を起こして行き先の URL に戻してもらう
  await lineBootstrap();
  const watching = watchRequest();
  if (watching && lineReady()) {
    await renderWatch(watching);
    return;
  }
  // LINE のトークやリッチメニューから ?view=notes などで来た → その画面へ
  const view = viewRequest();
  if (view) history.replaceState(null, "", `${location.pathname}#${view}`);
  cameForLineNotes = view === "notes";
  // ホーム画面のアイコンから開いて、まだ通知を聞いていない（許可も拒否もしていない）なら、通知の画面から始める。
  // 入口がフッターや受付画面にしか無く、アイコンから開くと見つけにくいため
  if (pushOn && isStandalone(window) && (!location.hash || location.hash === "#home")
      && window.Notification?.permission === "default") {
    history.replaceState(null, "", `${location.pathname}${location.search}#notify`);
  } else if (pushOn && isStandalone(window) && !location.hash) {
    // 通知を聞き終えた（許可・拒否した／聞けない）端末は、ホーム画面のアイコンから開くと「今日の問い」から始める（LINE で問いが届くのと同じ入口）
    history.replaceState(null, "", `${location.pathname}${location.search}#today`);
  }
  setupAppNav();
  setupStaffPill();   // 待たない（運営の端末だけ、ヘッダーに「承認」が出る）
  await syncData();
  await handleRouting();
}

/**
 * 「返事がきたら LINE で知らせてもらう」で開かれた（LIFF・?watch=<問いの id>）
 * LINE にログインして、この問いの返事を待つ。知らせは公式LINE「なんでポスト」から届く
 * @param {string} questionId
 */
async function renderWatch(questionId) {
  mainContainer.innerHTML = `
    <div class="receipt-container">
      <div class="receipt-card" aria-live="polite">
        <h1 id="watch-heading" class="receipt-title" tabindex="-1">LINE につないでいます…</h1>
      </div>
    </div>
  `;
  let ok = false;
  let message = "";
  try {
    const idToken = await lineIdToken();
    await watchQuestion(questionId, idToken);
    ok = true;
  } catch (e) {
    console.error(e);
    const code = String(e?.message || "");
    message = code.includes("question_not_found") ? "この問いが見つかりませんでした。"
      : code.includes("too_many_watches") ? "LINE で待てる問いは 50 までです。"
      : "LINE で確かめられませんでした。少し待ってから、もう一度ボタンを押してください。";
  }
  history.replaceState(null, "", location.pathname);
  mainContainer.innerHTML = `
    <div class="receipt-container">
      <div class="receipt-card paper-settle-animation">
        <h1 id="watch-heading" class="receipt-title" tabindex="-1">${ok ? "返事がきたら LINE で知らせます" : "うまくいきませんでした"}</h1>
        ${ok ? `
          <p class="receipt-status-text">公式LINE「なんでポスト」から届きます</p>
          <p class="receipt-sub-notice">届くのは「返事が届いた」とリンクだけ。問いの中身は LINE に出しません。<br>
            「なんでポスト」を友だちにしていないと届きません。</p>
        ` : `<p class="receipt-status-text">${escapeHtml(message)}</p>`}
        <div class="receipt-actions">
          ${ok ? `<a href="${FRIEND_URL}" class="btn btn-line btn-block">「なんでポスト」を友だちに追加</a>` : ""}
          <a href="#inbox" class="btn btn-primary btn-block">自分への返事を見る</a>
          <a href="#home" class="btn btn-secondary btn-block">みんなの問いへ</a>
        </div>
      </div>
    </div>
  `;
  document.getElementById("watch-heading")?.focus();
  announce(ok ? "返事がきたら LINE で知らせます" : "うまくいきませんでした");
  // ここから先のボタンはふつうの画面へ（hashchange で handleRouting が動く）
  syncData().catch(() => {});
}

// api.js がトップレベル await を持つため、このモジュールの評価は DOMContentLoaded より
// 後になることがある。その場合 DOMContentLoaded は二度と発火しないので、読み込み済みなら直接起動する。
if (document.readyState === "loading") {
  window.addEventListener("DOMContentLoaded", boot);
} else {
  boot();
}
