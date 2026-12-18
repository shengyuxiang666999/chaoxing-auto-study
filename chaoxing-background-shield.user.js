// ==UserScript==
// @name         学习通后台播放盾
// @namespace    local.chaoxing.background-shield
// @version      1.1.0
// @description  阻止失焦/切后台/最小化时暂停视频；1x 自动续播；视频播完后 30 秒仍未进入下一节时自动跳转下一节。
// @match        *://*.chaoxing.com/*
// @match        *://*.chaoxing.cn/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(() => {
  'use strict';

  const CFG = {
    mute: true,
    tickMs: 1000,
    playRetryMs: 5000,
    maxPlayAttempts: 8,
    autoNext: true,
    nextAfterVideoEndMs: 30000,
    nextClickCooldownMs: 8000,
  };

  // Capture the genuine visibility/focus functions before the page sees our
  // spoofed values. They let us tell whether the browser is really in the
  // background, so we can stop the player from pausing itself there.
  const realHiddenDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden');
  const realVisibilityDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');
  const realHasFocus = Document.prototype.hasFocus;

  function realHidden() {
    try {
      if (realVisibilityDesc && typeof realVisibilityDesc.get === 'function') {
        return realVisibilityDesc.get.call(document) !== 'visible';
      }
    } catch {}
    try {
      if (realHiddenDesc && typeof realHiddenDesc.get === 'function') {
        return Boolean(realHiddenDesc.get.call(document));
      }
    } catch {}
    return false;
  }

  function realFocus() {
    try { return Boolean(realHasFocus.call(document)); } catch { return true; }
  }

  if (window.top === window) {
    try {
      Object.defineProperty(window, '__cxRealState', {
        configurable: true,
        value: {
          isBackground() {
            try { return realHidden() || !realFocus(); } catch { return false; }
          },
        },
      });
    } catch {}
  }

  function actuallyBackground() {
    try {
      const topState = window.top.__cxRealState;
      if (topState && typeof topState.isBackground === 'function') {
        return topState.isBackground();
      }
    } catch {}
    try { return realHidden() || !realFocus(); } catch { return false; }
  }

  // ---------- 1. 屏蔽失焦/隐藏事件 ----------
  const BLOCKED_EVENTS = new Set([
    'blur', 'visibilitychange', 'webkitvisibilitychange', 'pagehide', 'freeze',
  ]);
  try {
    for (const type of BLOCKED_EVENTS) {
      window.addEventListener(type, (e) => e.stopImmediatePropagation(), true);
    }
    for (const type of ['visibilitychange', 'webkitvisibilitychange', 'freeze']) {
      document.addEventListener(type, (e) => e.stopImmediatePropagation(), true);
    }
  } catch {}

  try {
    const origAdd = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function(type, listener, options) {
      if (BLOCKED_EVENTS.has(String(type).toLowerCase())) return;
      return origAdd.call(this, type, listener, options);
    };
  } catch {}

  // Some players pause by calling media.pause() from a timer or blur handler
  // that was registered before this script ran. While the browser is really
  // in the background, swallow that pause unless a quiz dialog is present.
  try {
    const quizSel = [
      '.ans-videoquiz', '.videoquiz', '.ans-videoquiz-opts', '.ans-videoquiz-title',
      '[class*="videoquiz"]', '[id*="videoquiz"]',
    ].join(',');
    let blockedPauseCount = 0;
    const origPause = HTMLMediaElement.prototype.pause;
    HTMLMediaElement.prototype.pause = function() {
      try {
        const nearEnd = Number.isFinite(this.duration) && this.currentTime >= this.duration - 0.6;
        if (!this.ended && !nearEnd && actuallyBackground() && !document.querySelector(quizSel)) {
          blockedPauseCount++;
          try { document.documentElement.setAttribute('data-cx-pause-blocked', String(blockedPauseCount)); } catch {}
          return;
        }
      } catch {}
      return origPause.apply(this, arguments);
    };
  } catch {}

  // ---------- 2. 页面层永远看到“前台” ----------
  try {
    for (const prop of ['hidden', 'webkitHidden']) {
      try { Object.defineProperty(Document.prototype, prop, { configurable: true, get: () => false }); } catch {}
    }
    for (const prop of ['visibilityState', 'webkitVisibilityState']) {
      try { Object.defineProperty(Document.prototype, prop, { configurable: true, get: () => 'visible' }); } catch {}
    }
    try { Document.prototype.hasFocus = () => true; } catch {}
    for (const prop of ['onblur', 'onvisibilitychange', 'onwebkitvisibilitychange', 'onpagehide']) {
      try { Object.defineProperty(window, prop, { configurable: true, get: () => null, set: () => {} }); } catch {}
    }
  } catch {}

  window.__cxBackgroundShield = '1.1.0';

  // ---------- 3. DOM / video helpers ----------
  const textOf = (el) => String((el && (el.innerText || el.textContent || el.value)) || '')
    .replace(/\s+/g, ' ').trim();

  const visible = (el) => {
    if (!el || !el.isConnected) return false;
    let r;
    try { r = el.getBoundingClientRect(); } catch { return false; }
    if (r.width <= 2 || r.height <= 2) return false;
    const win = el.ownerDocument && el.ownerDocument.defaultView;
    let s;
    try { s = (win || window).getComputedStyle(el); } catch { return false; }
    return s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity) !== 0;
  };

  function primaryVideo() {
    let best = null;
    let bestArea = 0;
    for (const v of document.querySelectorAll('video')) {
      const r = v.getBoundingClientRect();
      if (r.width < 8 || r.height < 8) continue;
      const area = r.width * r.height;
      if (area > bestArea) { bestArea = area; best = v; }
    }
    return best;
  }

  const QUIZ_SELECTORS = [
    '.ans-videoquiz', '.videoquiz', '.ans-videoquiz-opts', '.ans-videoquiz-title',
    '[class*="videoquiz"]', '[id*="videoquiz"]',
  ];

  function docHasQuiz(doc) {
    for (const sel of QUIZ_SELECTORS) {
      try {
        for (const el of doc.querySelectorAll(sel)) {
          if (visible(el) && textOf(el)) return true;
        }
      } catch {}
    }
    try {
      for (const el of doc.querySelectorAll('div[class*="popup"],div[class*="dialog"],div[class*="modal"]')) {
        if (!visible(el)) continue;
        const t = textOf(el);
        if (t && t.length < 120 && /(弹题|回答问题|请回答|随堂练习)/.test(t)) return true;
      }
    } catch {}
    return false;
  }

  function hasQuiz() {
    return docHasQuiz(document);
  }

  // Walk same-origin frames only; cross-origin access just throws and is skipped.
  function walkSameOrigin(visit, rootWin = window, depth = 0) {
    if (depth > 8) return;
    let doc;
    try { doc = rootWin.document; } catch { return; }
    try { visit(doc, rootWin); } catch {}
    let frames = [];
    try { frames = [...doc.querySelectorAll('iframe,frame')]; } catch {}
    for (const f of frames) {
      let cw = null;
      try { cw = f.contentWindow; } catch {}
      if (cw) walkSameOrigin(visit, cw, depth + 1);
    }
  }

  function primaryVideoDeep() {
    let best = null;
    let bestArea = 0;
    walkSameOrigin((doc) => {
      let list = [];
      try { list = doc.querySelectorAll('video'); } catch { return; }
      for (const v of list) {
        let r;
        try { r = v.getBoundingClientRect(); } catch { continue; }
        if (r.width < 8 || r.height < 8) continue;
        const area = r.width * r.height;
        if (area > bestArea) { bestArea = area; best = v; }
      }
    });
    return best;
  }

  function hasQuizDeep() {
    let found = false;
    walkSameOrigin((doc) => {
      if (!found && docHasQuiz(doc)) found = true;
    });
    return found;
  }

  function hasAntiSpiderDeep() {
    let found = false;
    walkSameOrigin((doc, win) => {
      if (found) return;
      try {
        const u = String(win.location.href || '');
        if (/antispiderShowVerify|processVerify/.test(u)) found = true;
      } catch {}
      try {
        if (!found && /操作异常/.test(textOf(doc.body)) && /验证码/.test(textOf(doc.body))) found = true;
      } catch {}
    });
    return found;
  }

  function findNextButton() {
    for (const sel of ['#prevNextFocusNext', '.nextChapter', '[class*="nextChapter"]', '[id*="nextChapter"]']) {
      try {
        for (const el of document.querySelectorAll(sel)) {
          if (visible(el) && !el.disabled) return el;
        }
      } catch {}
    }
    for (const el of document.querySelectorAll('a,button,div,span')) {
      if (!visible(el) || el.disabled) continue;
      if (textOf(el) === '下一节' || textOf(el) === '下一章') return el;
    }
    return null;
  }

  function currentChapterId() {
    // The URL is updated by getTeacherAjax before the new player finishes loading.
    try {
      const fromUrl = new URL(location.href).searchParams.get('chapterId');
      if (fromUrl) return fromUrl;
    } catch {}
    try {
      const active = document.querySelector('.posCatalog_select.posCatalog_active');
      const id = active && active.id ? String(active.id).replace(/^cur/, '') : '';
      if (id) return id;
    } catch {}
    return '';
  }

  function goNextChapter() {
    const current = currentChapterId();
    const leaves = [...document.querySelectorAll('.posCatalog_select')]
      .filter((el) => !el.classList.contains('firstLayer'));

    let idx = leaves.findIndex((el) => String(el.id || '').replace(/^cur/, '') === current);
    if (idx < 0) {
      const active = document.querySelector('.posCatalog_select.posCatalog_active');
      idx = leaves.indexOf(active);
    }
    if (idx >= 0) {
      const next = leaves[idx + 1];
      if (!next) return false; // already at the last section
      const name = next.querySelector('.posCatalog_name') || next;
      try { name.click(); return true; } catch { return false; }
    }

    // Fallback when the sidebar has not rendered yet.
    const btn = findNextButton();
    if (!btn) return false;
    try { btn.click(); return true; } catch { return false; }
  }

  // ---------- 4. 自动播放 / 30 秒自动下一节 ----------
  let currentVideoKey = '';
  let playAttempts = 0;
  let lastPlayAttempt = 0;
  let lastProgressTime = -1;

  const endedWatched = new WeakSet();

  function ensureEndedListener(v) {
    if (!v || endedWatched.has(v)) return;
    endedWatched.add(v);
    try {
      v.addEventListener('ended', () => {
        try {
          if (window.top === window) {
            armAutoNextFromEnded(Date.now());
          } else {
            window.top.postMessage({ __cxVideoEnded: true, at: Date.now() }, '*');
          }
        } catch {}
      });
    } catch {}
  }

  // Top-frame auto-next state
  let topChapterId = '';
  let autoEndChapter = '';
  let autoEndAt = 0;
  let autoTimer = null;
  let autoCooldownUntil = 0;
  let autoSeq = 0;

  function logAutoEvent(ev) {
    try {
      const events = window.__cxAutoNextEvents || (window.__cxAutoNextEvents = []);
      events.push(Object.assign({ t: Date.now() }, ev));
      if (events.length > 40) events.shift();
    } catch {}
  }

  function resetAutoState(clearCooldown) {
    autoSeq++;
    if (autoTimer) {
      clearTimeout(autoTimer);
      autoTimer = null;
    }
    autoEndChapter = '';
    autoEndAt = 0;
    if (clearCooldown) autoCooldownUntil = 0;
  }

  function armAutoNextFromEnded(endAt) {
    if (window.top !== window) return;
    if (!CFG.autoNext) return;
    const cid = currentChapterId();
    if (!cid) return;
    const nowMs = Date.now();
    if (nowMs < autoCooldownUntil) return;
    if (autoEndChapter === cid) return;

    if (autoTimer) {
      clearTimeout(autoTimer);
      autoTimer = null;
    }
    autoEndChapter = cid;
    autoEndAt = Number.isFinite(endAt) ? endAt : nowMs;
    const wait = Math.max(0, CFG.nextAfterVideoEndMs - (nowMs - autoEndAt));
    const seq = ++autoSeq;
    logAutoEvent({ event: 'arm', chapter: cid, wait });

    autoTimer = setTimeout(() => {
      autoTimer = null;
      if (seq !== autoSeq) return;
      if (currentChapterId() !== cid) {
        resetAutoState(true);
        return;
      }
      const v = primaryVideoDeep();
      if (v && !v.ended) {
        resetAutoState(false);
        return;
      }
      if (hasQuizDeep() || hasAntiSpiderDeep()) {
        logAutoEvent({ event: 'blocked', chapter: cid });
        autoEndChapter = '';
        autoEndAt = 0;
        return;
      }

      const clicked = goNextChapter();
      autoCooldownUntil = Date.now() + CFG.nextClickCooldownMs;
      autoEndChapter = '';
      autoEndAt = 0;
      logAutoEvent({ event: 'click', chapter: cid, clicked });
    }, wait);
  }

  function topAutoNextTick() {
    const cid = currentChapterId();
    if (!cid) return;

    if (cid !== topChapterId) {
      topChapterId = cid;
      resetAutoState(true);
      logAutoEvent({ event: 'chapter', chapter: cid });
    }

    const v = primaryVideoDeep();
    if (!v) return;
    if (v.ended) {
      armAutoNextFromEnded(Date.now());
    } else if (autoEndChapter === cid) {
      // The same video started replaying before the timeout fired.
      resetAutoState(false);
    }
  }

  if (window.top === window) {
    window.addEventListener('message', (ev) => {
      const d = ev.data;
      if (!d || d.__cxVideoEnded !== true) return;
      if (ev.source === window) return;
      armAutoNextFromEnded(typeof d.at === 'number' ? d.at : Date.now());
    });
    window.__cxAutoNextVersion = '1.1.0';
  }

  function tick() {
    const v = primaryVideo();
    if (v) {
      ensureEndedListener(v);
      if (!hasQuiz()) {
        const key = `${v.currentSrc || v.src || ''}|${Number.isFinite(v.duration) ? Math.round(v.duration) : ''}`;
        if (key !== currentVideoKey) {
          currentVideoKey = key;
          playAttempts = 0;
          lastPlayAttempt = 0;
          lastProgressTime = -1;
        }

        // Playback that actually advances resets the failure budget. This keeps
        // a brief legitimate pause (for example a quiz) from exhausting retries.
        if (Number.isFinite(v.currentTime) && v.currentTime > lastProgressTime + 0.4) {
          lastProgressTime = v.currentTime;
          playAttempts = 0;
        }

        if (!v.ended && v.paused && playAttempts < CFG.maxPlayAttempts && Date.now() - lastPlayAttempt >= CFG.playRetryMs) {
          playAttempts++;
          lastPlayAttempt = Date.now();
          if (CFG.mute) v.muted = true;

          let clicked = false;
          const big = document.querySelector('.vjs-big-play-button');
          if (big && visible(big)) {
            try { big.click(); clicked = true; } catch {}
          }
          if (!clicked) {
            const ctl = document.querySelector('.vjs-play-control');
            if (ctl && visible(ctl)) {
              try { ctl.click(); clicked = true; } catch {}
            }
          }
          if (!clicked) {
            try { v.play(); } catch {}
          } else {
            // A background tab may reject play() triggered by the UI handler.
            // A muted play() is accepted; this only runs while it is paused.
            setTimeout(() => {
              if (v.paused && !v.ended) {
                try {
                  if (CFG.mute) v.muted = true;
                  v.play();
                } catch {}
              }
            }, 400);
          }
        }
      }
    }

    if (window.top !== window) return;
    if (CFG.autoNext) topAutoNextTick();
  }

  setInterval(tick, CFG.tickMs);
  document.addEventListener('DOMContentLoaded', () => { try { tick(); } catch {} }, { once: true });
})();
