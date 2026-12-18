// Student screen: join with a code, answer questions, see results live.
/* global io, QZ, document, window, localStorage */
(function () {
  'use strict';
  const { h, toast, renderMedia, LETTERS, splitEmoji, fmtTime, countdown, bubbles, confetti, beep, leaderboard } = QZ;

  bubbles();
  const app = document.getElementById('app');
  const socket = io({ transports: ['websocket', 'polling'] });
  const STORE_KEY = 'quizblast.player';

  let me = loadMe(); // { code, playerId, name }
  let view = null;
  let stopTimer = null;
  let renderedKey = null;
  let lastCountEl = null;

  function loadMe() {
    try {
      return JSON.parse(localStorage.getItem(STORE_KEY)) || null;
    } catch (_) {
      return null;
    }
  }
  function saveMe(v) {
    me = v;
    if (v) localStorage.setItem(STORE_KEY, JSON.stringify(v));
    else localStorage.removeItem(STORE_KEY);
  }

  const urlCode = new URLSearchParams(window.location.search).get('code');

  socket.on('connect', () => {
    // Reconnect after a phone sleep or network blip: same player, same score.
    if (me && me.playerId && (!urlCode || urlCode === me.code)) {
      socket.emit('player:join', { code: me.code, name: me.name, playerId: me.playerId }, (res) => {
        if (!res.ok) {
          saveMe(null);
          showJoin(urlCode || '', res.error);
        }
      });
    } else if (!view) {
      showJoin(urlCode || '');
    }
  });

  socket.on('disconnect', () => toast('Connection lost, reconnecting…', true));
  socket.on('player:state', (v) => render(v));
  socket.on('player:count', (n) => {
    if (view && lastCountEl) {
      view.playerCount = n;
      lastCountEl.textContent = n === 1 ? '1 player has joined' : `${n} players have joined`;
    }
  });
  socket.on('player:kicked', () => {
    saveMe(null);
    view = null;
    showJoin('', 'You were removed from the quiz by the host.');
  });

  // ---------- join ----------
  function showJoin(code, error) {
    cleanup();
    renderedKey = 'join';
    const codeInput = h('input.input.code-input', {
      inputMode: 'numeric', autocomplete: 'off', maxLength: 6, placeholder: '000000', value: code || '',
      'aria-label': 'Game code',
    });
    const nameInput = h('input.input', {
      maxLength: 24, placeholder: 'Your name', autocomplete: 'nickname', value: (me && me.name) || '',
      'aria-label': 'Your name', style: { textAlign: 'center', fontSize: '20px', fontWeight: '700', marginTop: '12px' },
    });
    const err = h('div.error-text', error || '');
    const btn = h('button.btn.primary.big', { type: 'submit' }, 'Join the quiz 🚀');
    codeInput.addEventListener('input', () => {
      codeInput.value = codeInput.value.replace(/\D/g, '').slice(0, 6);
    });
    const form = h('form.card.join-card',
      { onsubmit: (e) => {
        e.preventDefault();
        err.textContent = '';
        const c = codeInput.value.trim();
        const n = nameInput.value.trim();
        if (c.length !== 6) return (err.textContent = 'Enter the 6-digit code from the screen');
        if (!n) return (err.textContent = 'Enter your name');
        btn.disabled = true;
        socket.emit('player:join', { code: c, name: n }, (res) => {
          btn.disabled = false;
          if (!res.ok) return (err.textContent = res.error);
          saveMe({ code: res.code, playerId: res.playerId, name: n });
          beep('start');
        });
      } },
      h('div.brand', { style: { color: 'var(--ink)', justifyContent: 'center' } }, h('span.logo', '⚡'), 'QuizBlast'),
      h('h1', 'Ready to play?'),
      h('p.muted', 'Enter the game code shown on your professor’s screen.'),
      codeInput, nameInput, btn, err);
    app.replaceChildren(h('div.center-wrap', form));
    (code ? nameInput : codeInput).focus();
  }

  // ---------- views ----------
  function cleanup() {
    if (stopTimer) stopTimer();
    stopTimer = null;
    lastCountEl = null;
  }

  function topbar(v) {
    return h('div.topbar',
      h('div.brand', h('span.logo', '⚡'), h('span', v.title)),
      h('div.meta',
        v.state !== 'lobby' && v.total ? h('span.pill', `Q ${v.index + 1} / ${v.total}`) : null,
        h('span.pill', '👤 ', v.you.name),
        h('span.pill', '⭐ ', v.you.score.toLocaleString())));
  }

  function render(v) {
    view = v;
    const key = `${v.state}:${v.index}:${v.question ? v.question.id : ''}:${v.myAnswer.answered}`;
    // Don't wipe a half-typed answer if the same state is pushed again.
    if (key === renderedKey && v.state === 'question') return;
    renderedKey = key;
    cleanup();
    if (v.state === 'lobby') return renderLobby(v);
    if (v.state === 'question') return v.myAnswer.answered ? renderLocked(v, v.myAnswer.elapsedMs) : renderQuestion(v);
    if (v.state === 'reveal') return renderReveal(v);
    if (v.state === 'ended') return renderEnded(v);
  }

  function renderLobby(v) {
    lastCountEl = h('p', v.playerCount === 1 ? '1 player has joined' : `${v.playerCount} players have joined`);
    app.replaceChildren(
      topbar(v),
      h('div.center-wrap',
        h('div.big-msg',
          h('div.avatar', v.you.name.slice(0, 1).toUpperCase()),
          h('h1', 'You’re in, ', v.you.name, '!'),
          h('p', 'See your name on the big screen? The quiz starts soon',
            h('span.dots', h('span', '.'), h('span', '.'), h('span', '.'))),
          lastCountEl)));
  }

  function renderQuestion(v) {
    const q = v.question;
    const timerEl = q.timeLimit ? h('div.timer', h('b')) : null;
    const body = h('div.q-wrap',
      h('div.q-head', timerEl, h('div.spacer'), h('span.pill', typeLabel(q))),
      q.prompt ? h('div.q-prompt', q.prompt) : null,
      renderMedia(q.media, { autoplay: false }),
      answerArea(v, q));
    app.replaceChildren(topbar(v), body);
    if (timerEl && v.remainingMs != null) {
      stopTimer = countdown(timerEl, v.remainingMs, q.timeLimit, (s) => s <= 5 && s > 0 && beep('tick'));
    }
  }

  function typeLabel(q) {
    return { mcq: '✅ Pick one', text: '⌨️ Type it', open: '💬 Your thoughts', poll: '📊 Poll', mood: '💗 Mood check' }[q.type] +
      (q.anonymous ? ' · anonymous' : '');
  }

  function send(q, value, btns) {
    btns.forEach((b) => (b.disabled = true));
    socket.emit('player:answer', { questionId: q.id, value }, (res) => {
      if (!res.ok) {
        btns.forEach((b) => (b.disabled = false));
        return toast(res.error, true);
      }
      view.myAnswer = { answered: true, elapsedMs: res.elapsedMs };
      renderedKey = `${view.state}:${view.index}:${q.id}:true`;
      renderLocked(view, res.elapsedMs);
    });
  }

  function answerArea(v, q) {
    if (q.type === 'mcq' || q.type === 'poll') {
      const btns = [];
      const grid = h('div.options.mobile-stack', q.options.map((o, i) => {
        const b = h(`button.opt.c${i}`, { style: { animationDelay: i * 0.05 + 's' }, onclick: () => send(q, o.id, btns) },
          h('span.tag', LETTERS[i]), h('span', o.text));
        btns.push(b);
        return b;
      }));
      return grid;
    }
    if (q.type === 'mood') {
      let chosen = null;
      const btns = [];
      const comment = q.allowComment
        ? h('textarea.input', { maxLength: 500, placeholder: 'What’s on your mind? (optional, anonymous)', rows: 2 })
        : null;
      const submit = h('button.btn.primary.big', { disabled: true, style: { width: '100%', marginTop: '12px' },
        onclick: () => send(q, { optionId: chosen, comment: comment ? comment.value : '' }, [submit, ...btns]) }, 'Send anonymously 💌');
      const grid = h('div.options.mood-grid', q.options.map((o, i) => {
        const [emoji, label] = splitEmoji(o.text);
        const b = h(`button.opt.c${i}`, { style: { animationDelay: i * 0.05 + 's' }, onclick: () => {
          chosen = o.id;
          btns.forEach((x) => x.classList.toggle('chosen', x === b));
          submit.disabled = false;
        } }, emoji ? h('span.emoji', emoji) : null, h('span', label));
        btns.push(b);
        return b;
      }));
      return h('div', grid, h('div.answer-box', { style: { marginTop: '14px' } }, comment, submit),
        h('p', { style: { color: '#fff', textAlign: 'center', opacity: 0.85 } }, '🔒 Nobody, not even the professor, sees who sent what.'));
    }
    // text and open answers
    const isOpen = q.type === 'open';
    const input = isOpen
      ? h('textarea.input', { maxLength: 2000, rows: 4, placeholder: 'Write your answer…' })
      : h('input.input', { maxLength: 300, placeholder: 'Type your answer…', autocomplete: 'off', autocapitalize: 'off' });
    const submit = h('button.btn.primary.big', { type: 'submit', style: { width: '100%', marginTop: '12px' } }, 'Submit ⚡');
    const form = h('form.answer-box', { onsubmit: (e) => {
      e.preventDefault();
      if (!input.value.trim()) return toast('Type an answer first', true);
      send(q, input.value, [submit]);
    } }, input, submit, q.anonymous ? h('p.hint', '🔒 Your answer is anonymous.') : null);
    setTimeout(() => input.focus(), 50);
    return form;
  }

  function renderLocked(v, elapsedMs) {
    cleanup();
    const q = v.question;
    const timerEl = q.timeLimit ? h('div.timer', h('b')) : null;
    const scored = q.type === 'mcq' || q.type === 'text';
    app.replaceChildren(topbar(v), h('div.q-wrap',
      h('div.q-head', timerEl),
      h('div.center-wrap', h('div.locked',
        h('div.big', scored ? '🔒' : '💌'),
        h('h2', scored ? 'Answer locked in!' : 'Thanks for sharing!'),
        scored ? h('div.time', '⏱ ', fmtTime(elapsedMs)) : null,
        h('p', 'Waiting for everyone else', h('span.dots', h('span', '.'), h('span', '.'), h('span', '.')))))));
    if (timerEl && v.remainingMs != null) {
      // remainingMs was measured when the question view arrived; good enough for display.
      stopTimer = countdown(timerEl, Math.max(0, v.remainingMs - elapsedMs), q.timeLimit);
    }
  }

  function renderReveal(v) {
    const q = v.question;
    const r = v.reveal || { mine: { answered: false }, fastest: [], optionCounts: null };
    const mine = r.mine;
    const scored = q.type === 'mcq' || q.type === 'text';
    let verdict;
    if (!scored) {
      verdict = h('div.verdict.neutral', h('div.big', q.type === 'mood' ? '💗' : '📊'),
        h('h2', mine.answered ? 'Thanks for answering!' : 'Here’s what everyone said'));
    } else if (!mine.answered) {
      verdict = h('div.verdict.bad', h('div.big', '⌛'), h('h2', 'Too slow this time!'), h('div', 'Get ready for the next one.'));
      beep('bad');
    } else if (mine.correct) {
      verdict = h('div.verdict.good', h('div.big', '🎉'), h('h2', 'Correct!'),
        h('div', '⏱ ', fmtTime(mine.elapsedMs), mine.fastestRank ? ` · #${mine.fastestRank} fastest` : ''),
        h('div.pts', '+', mine.points.toLocaleString(), ' points'));
      beep('good');
      if (mine.fastestRank && mine.fastestRank <= v.leaderboardSize) confetti(2500);
    } else {
      verdict = h('div.verdict.bad', h('div.big', '😬'), h('h2', 'Not quite'), h('div', 'Shake it off, next one is yours!'));
      beep('bad');
    }

    const parts = [verdict];
    if (q.prompt) parts.push(h('div.q-prompt', { style: { fontSize: 'clamp(18px,2.6vw,26px)' } }, q.prompt));
    if (r.optionCounts) parts.push(optionResults(q, r, mine));
    if (q.type === 'text' && q.acceptedAnswers) {
      parts.push(h('div.board', h('h3', '✅ Correct answer'), h('div', { style: { fontSize: '22px', fontWeight: 800 } }, q.acceptedAnswers.join('  /  '))));
    }
    if (scored) {
      parts.push(leaderboard({ title: `Fastest correct answers (top ${v.leaderboardSize})`, icon: '⚡', rows: r.fastest,
        valueOf: (x) => fmtTime(x.elapsedMs), meId: v.you.id, emptyText: 'Nobody got this one right' }));
    }
    parts.push(h('div.pill', { style: { alignSelf: 'center', fontSize: '16px' } },
      `You’re #${v.you.rank} of ${v.playerCount} · ${v.you.score.toLocaleString()} points`));
    app.replaceChildren(topbar(v), h('div.q-wrap', parts));
  }

  function optionResults(q, r, mine) {
    const total = r.optionCounts.reduce((a, b) => a + b.count, 0) || 1;
    const correct = new Set(q.correct || []);
    const isMood = q.type === 'mood';
    return h(isMood ? 'div.options.mood-grid' : 'div.options.mobile-stack', q.options.map((o, i) => {
      const c = r.optionCounts.find((x) => x.id === o.id) || { count: 0 };
      const pct = Math.round((c.count / total) * 100);
      const isCorrect = correct.has(o.id);
      const cls = [`opt`, `c${i}`];
      if (q.type === 'mcq') cls.push(isCorrect ? 'correct' : 'dim');
      if (mine.optionId === o.id) cls.push('chosen');
      const [emoji, label] = isMood ? splitEmoji(o.text) : [null, o.text];
      const bar = h('span.bar', { style: { width: '0%' } });
      requestAnimationFrame(() => requestAnimationFrame(() => (bar.style.width = pct + '%')));
      return h('button.' + cls.join('.'), { disabled: true },
        isMood ? (emoji ? h('span.emoji', emoji) : null) : h('span.tag', isCorrect ? '✓' : LETTERS[i]),
        h('span', label), h('span.count', q.type === 'mcq' ? c.count : pct + '%'), bar);
    }));
  }

  function renderEnded(v) {
    const top = v.overall || [];
    const podium = h('div.podium', [1, 0, 2].map((idx) => {
      const p = top[idx];
      if (!p) return null;
      return h(`div.step.p${idx + 1}`, h('div.who', p.name), h('div.score', p.score.toLocaleString(), ' pts'),
        h('div.block', ['🥇', '🥈', '🥉'][idx]));
    }));
    const inTop3 = top.slice(0, 3).some((p) => p.playerId === v.you.id);
    app.replaceChildren(topbar(v), h('div.q-wrap',
      h('div.big-msg', h('h1', '🏁 Quiz complete!'),
        h('p', `You finished #${v.you.rank} of ${v.playerCount} with ${v.you.score.toLocaleString()} points and ${v.you.correctCount} correct.`)),
      podium,
      leaderboard({ title: 'Final standings', rows: top, valueOf: (x) => x.score.toLocaleString() + ' pts', meId: v.you.id }),
      h('button.btn.ghost.on-dark', { style: { alignSelf: 'center' }, onclick: () => {
        saveMe(null);
        window.location.href = '/';
      } }, 'Join another quiz')));
    confetti(inTop3 ? 6000 : 3000);
  }
})();
