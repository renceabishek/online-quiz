// Shared browser helpers for the student, host and admin pages.
/* global window, document */
(function () {
  'use strict';

  const esc = (s) =>
    String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  /** h('div.cls', {attrs}, children...) tiny element builder. Strings are text, never HTML. */
  function h(tag, attrs, ...children) {
    const [name, ...classes] = tag.split('.');
    const el = document.createElement(name || 'div');
    if (classes.length) el.className = classes.join(' ');
    if (attrs != null && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) {
      children.unshift(attrs);
      attrs = null;
    }
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'class') el.className += ' ' + v;
      else if (k in el && k !== 'list') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat(Infinity)) {
      if (c == null || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  let toastTimer;
  function toast(msg, bad) {
    let el = document.querySelector('.toast');
    if (!el) {
      el = h('div.toast');
      document.body.append(el);
    }
    el.textContent = msg;
    el.classList.toggle('bad', Boolean(bad));
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
  }

  function renderMedia(media, { autoplay } = {}) {
    if (!media || !media.url) return null;
    const wrap = h('div.media');
    if (media.kind === 'image') {
      wrap.append(h('img', { src: media.url, alt: 'Question image', loading: 'eager' }));
    } else if (media.kind === 'video') {
      wrap.append(h('video', { src: media.url, controls: true, playsInline: true, preload: 'auto', autoplay: Boolean(autoplay) }));
    } else if (media.kind === 'audio') {
      wrap.append(
        h('div.audio-card', h('div.note', '🎧'), h('div.muted', 'Listen carefully'),
          h('audio', { src: media.url, controls: true, preload: 'auto', autoplay: Boolean(autoplay) })),
      );
    }
    return wrap;
  }

  const LETTERS = 'ABCDEFGH';

  /** Splits a leading emoji off a label: "🤩 Excited" -> ["🤩", "Excited"]. */
  function splitEmoji(text) {
    const m = /^(\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*)\s*(.*)$/u.exec(text);
    return m ? [m[1], m[2]] : [null, text];
  }

  function fmtTime(ms) {
    if (ms == null) return '';
    if (ms < 1000) return ms.toFixed(3) + ' ms';
    return (ms / 1000).toFixed(6) + ' s';
  }

  /** Countdown ring. Returns a stop() function. */
  function countdown(el, remainingMs, totalSec, onTick) {
    const end = performance.now() + remainingMs;
    let raf;
    const b = el.querySelector('b') || el.appendChild(h('b'));
    function frame() {
      const left = Math.max(0, end - performance.now());
      el.style.setProperty('--p', totalSec ? left / (totalSec * 1000) : 1);
      const secs = Math.ceil(left / 1000);
      if (b.textContent !== String(secs)) {
        b.textContent = secs;
        if (onTick) onTick(secs);
      }
      el.classList.toggle('urgent', left <= 5000 && left > 0);
      if (left > 0) raf = requestAnimationFrame(frame);
    }
    frame();
    return () => cancelAnimationFrame(raf);
  }

  function bubbles() {
    const box = h('div.bubbles');
    for (let i = 0; i < 14; i++) {
      const size = 20 + Math.random() * 90;
      box.append(
        h('span', {
          style: {
            left: Math.random() * 100 + '%',
            width: size + 'px',
            height: size + 'px',
            animationDuration: 12 + Math.random() * 18 + 's',
            animationDelay: -Math.random() * 20 + 's',
          },
        }),
      );
    }
    document.body.prepend(box);
  }

  function confetti(duration = 3500) {
    const canvas = h('canvas.confetti');
    document.body.append(canvas);
    const ctx = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const resize = () => {
      canvas.width = innerWidth * dpr;
      canvas.height = innerHeight * dpr;
    };
    resize();
    const colors = ['#ff5470', '#2e8cff', '#f5a524', '#18b87d', '#9b5cff', '#ffcb3d', '#00b8c8'];
    const parts = Array.from({ length: 180 }, () => ({
      x: Math.random() * canvas.width,
      y: -Math.random() * canvas.height * 0.6,
      w: (6 + Math.random() * 8) * dpr,
      h: (8 + Math.random() * 10) * dpr,
      vy: (2 + Math.random() * 4) * dpr,
      vx: (Math.random() - 0.5) * 3 * dpr,
      rot: Math.random() * Math.PI,
      vr: (Math.random() - 0.5) * 0.3,
      c: colors[(Math.random() * colors.length) | 0],
    }));
    const start = performance.now();
    (function frame(t) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const fade = Math.max(0, 1 - Math.max(0, t - start - duration + 800) / 800);
      ctx.globalAlpha = fade;
      for (const p of parts) {
        p.x += p.vx;
        p.y += p.vy;
        p.rot += p.vr;
        if (p.y > canvas.height) p.y = -20;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.c;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      }
      if (t - start < duration) requestAnimationFrame(frame);
      else canvas.remove();
    })(start);
  }

  /** Short synthesized sounds (no audio files needed). */
  let audioCtx;
  function beep(kind) {
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const notes = { tick: [880, 0.05], good: [660, 0.12, 990, 0.18], bad: [220, 0.25], start: [523, 0.1, 659, 0.1, 784, 0.18] }[kind];
      if (!notes) return;
      let t = audioCtx.currentTime;
      for (let i = 0; i < notes.length; i += 2) {
        const o = audioCtx.createOscillator();
        const g = audioCtx.createGain();
        o.type = kind === 'bad' ? 'sawtooth' : 'triangle';
        o.frequency.value = notes[i];
        g.gain.setValueAtTime(0.15, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + notes[i + 1]);
        o.connect(g).connect(audioCtx.destination);
        o.start(t);
        o.stop(t + notes[i + 1]);
        t += notes[i + 1];
      }
    } catch (_) {
      /* sound is optional */
    }
  }

  function leaderboard({ title, icon, rows, valueOf, meId, emptyText }) {
    return h('div.board',
      h('h3', icon || '🏆', ' ', title),
      rows && rows.length
        ? h('ol', rows.map((r, i) =>
            h('li', { class: r.playerId === meId ? 'me' : '', style: { animationDelay: i * 0.06 + 's' } },
              h('span.rank', r.rank), h('span.nm', r.name), h('span.val', valueOf(r)))))
        : h('div.empty', emptyText || 'Nobody yet'));
  }

  window.QZ = { esc, h, toast, renderMedia, LETTERS, splitEmoji, fmtTime, countdown, bubbles, confetti, beep, leaderboard };
})();
