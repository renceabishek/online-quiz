// Live host screen for the professor (meant for the projector).
/* global io, QZ, document, window, localStorage, Blob, URL */
(function () {
  'use strict';
  const { h, toast, renderMedia, LETTERS, splitEmoji, fmtTime, countdown, bubbles, confetti, beep, leaderboard } = QZ;
  bubbles();
  const app = document.getElementById('app');
  const token = localStorage.getItem('quizblast.admin');
  if (!token) {
    window.location.href = '/admin';
    return;
  }

  const params = new URLSearchParams(window.location.search);
  let code = params.get('code');
  const quizId = params.get('quiz');
  const socket = io({ auth: { adminToken: token }, transports: ['websocket', 'polling'] });

  let view = null;
  let renderedKey = null;
  let stopTimer = null;
  const live = {}; // elements updated in place without a full re-render

  socket.on('auth:invalid', () => {
    localStorage.removeItem('quizblast.admin');
    window.location.href = '/admin';
  });

  socket.on('connect', () => {
    if (code) {
      socket.emit('host:attach', { code }, (res) => {
        if (!res.ok) showGone(res.error);
      });
    } else if (quizId && !view) {
      socket.emit('host:create', { quizId }, (res) => {
        if (!res.ok) return showGone(res.error);
        code = res.code;
        window.history.replaceState(null, '', `/host?code=${code}`);
      });
    } else if (!view) {
      showGone('No quiz selected.');
    }
  });
  socket.on('disconnect', () => toast('Connection lost, reconnecting…', true));
  socket.on('host:state', (v) => render(v));

  function showGone(msg) {
    app.replaceChildren(h('div.center-wrap', h('div.card.join-card', h('div', { style: { fontSize: '48px' } }, '🛰️'),
      h('h1', 'Session not available'), h('p.muted', msg),
      h('a.btn.primary', { href: '/admin' }, 'Back to dashboard'))));
  }

  function act(event, payload) {
    socket.emit(event, payload || {}, (res) => {
      if (!res.ok) toast(res.error, true);
    });
  }

  const joinUrl = () => `${window.location.origin}/?code=${view.code}`;

  // ---------- render ----------
  function render(v) {
    const prev = view;
    view = v;
    let key = `${v.state}:${v.index}:${v.question ? v.question.id : ''}`;
    if (v.state === 'reveal' || v.state === 'ended') key += `:${v.leaderboardSize}`;
    if (key === renderedKey) return update(v, prev);
    renderedKey = key;
    if (stopTimer) stopTimer();
    stopTimer = null;
    if (v.state === 'lobby') renderLobby(v);
    else if (v.state === 'question') renderQuestion(v);
    else if (v.state === 'reveal') renderReveal(v);
    else renderEnded(v);
    update(v, prev);
  }

  /** In-place updates for frequent changes (players joining, answers coming in). */
  function update(v) {
    if (live.playerCount) live.playerCount.textContent = v.players.length;
    if (live.cloud) {
      live.cloud.replaceChildren(...v.players.map((p) =>
        h('button.chip', { class: p.connected ? '' : 'off', title: 'Click to remove this player',
          onclick: () => window.confirm(`Remove ${p.name} from the quiz?`) && act('host:kick', { playerId: p.id }) }, p.name)));
      if (!v.players.length) live.cloud.append(h('div.pill', 'Waiting for students to join…'));
    }
    if (live.progressText) {
      const total = v.players.filter((p) => p.connected).length;
      live.progressText.textContent = `${v.answeredCount} / ${total} answered`;
      live.progressBar.style.width = (total ? Math.min(100, (v.answeredCount / total) * 100) : 0) + '%';
    }
  }

  function topbar(v, extra) {
    return h('div.topbar',
      h('a.brand', { href: '/admin', title: 'Dashboard' }, h('span.logo', '⚡'), h('span', v.title)),
      h('div.meta',
        extra,
        v.state !== 'lobby' && v.total ? h('span.pill', `Q ${Math.min(v.index + 1, v.total)} / ${v.total}`) : null,
        h('span.pill', 'Code ', h('b', v.code)),
        h('span.pill', '👥 ', (live.playerCount = h('span', v.players.length)))));
  }

  function lbControl(v) {
    const input = h('input.input', { type: 'number', min: 1, max: 50, value: v.leaderboardSize });
    const setSize = (n) => {
      const size = Math.max(1, Math.min(50, n));
      input.value = size;
      act('host:leaderboardSize', { size });
    };
    input.addEventListener('change', () => setSize(Number(input.value)));
    return h('div.control-card', h('h3', '🏆 Leaderboard size'),
      h('div.stepper',
        h('button.icon-btn', { onclick: () => setSize(Number(input.value) - 1) }, '−'), input,
        h('button.icon-btn', { onclick: () => setSize(Number(input.value) + 1) }, '＋'),
        h('span.muted', 'students shown')),
      h('div.hint', 'The fastest correct answers shown after each question.'));
  }

  function endButton() {
    return h('button.btn.ghost.small', { onclick: () => window.confirm('End the quiz now and show final results?') && act('host:end') }, '⏹ End quiz');
  }

  function reset() {
    for (const k of Object.keys(live)) delete live[k];
  }

  function renderLobby(v) {
    reset();
    live.cloud = h('div.player-cloud');
    const startBtn = h('button.btn.go.big', { onclick: () => {
      if (!view.players.length && !window.confirm('Nobody has joined yet. Start anyway?')) return;
      beep('start');
      act('host:start');
    } }, '▶ Start quiz');
    app.replaceChildren(
      topbar(v),
      h('div.host-grid',
        h('div',
          h('div.lobby-hero',
            h('div.join-info',
              h('div.url', 'Join at ', h('b', window.location.host), ' with code'),
              h('div.code', v.code),
              h('div', { style: { fontSize: '18px', opacity: 0.9 } }, 'or scan the QR code with your phone 📱')),
            h('div.qr', h('img', { src: `/api/qr?text=${encodeURIComponent(joinUrl())}`, alt: 'QR code to join' }))),
          h('h2.on-dark', { style: { marginTop: '26px' } }, 'Players'),
          live.cloud),
        h('div.side',
          h('div.control-card', h('h3', 'Ready?'), startBtn,
            h('button.btn.ghost', { onclick: () => act('host:mood') }, '💗 Quick mood check first'),
            h('button.btn.ghost', { onclick: () => {
              navigator.clipboard.writeText(joinUrl()).then(() => toast('Join link copied'), () => toast(joinUrl()));
            } }, '🔗 Copy join link')),
          lbControl(v),
          h('div.control-card', h('h3', 'Tips'),
            h('div.hint', 'Click a name to remove that player. Students who lose connection rejoin automatically with their score.')))));
  }

  function questionBlock(v, { reveal }) {
    const q = v.question;
    const parts = [];
    if (q.prompt) parts.push(h('div.q-prompt', q.prompt));
    if (!reveal) parts.push(renderMedia(q.media, { autoplay: true }));
    if (q.options.length) {
      const counts = reveal && v.results && v.results.optionCounts;
      const total = counts ? counts.reduce((a, b) => a + b.count, 0) || 1 : 1;
      const isMood = q.type === 'mood';
      parts.push(h(isMood ? 'div.options.mood-grid' : 'div.options', q.options.map((o, i) => {
        const c = counts ? (counts.find((x) => x.id === o.id) || { count: 0 }).count : null;
        const isCorrect = (q.correct || []).includes(o.id);
        const cls = ['opt', `c${i}`];
        if (reveal && q.type === 'mcq') cls.push(isCorrect ? 'correct' : 'dim');
        const [emoji, label] = isMood ? splitEmoji(o.text) : [null, o.text];
        const bar = counts ? h('span.bar', { style: { width: '0%' } }) : null;
        if (bar) requestAnimationFrame(() => requestAnimationFrame(() => (bar.style.width = Math.round((c / total) * 100) + '%')));
        return h('button.' + cls.join('.'), { disabled: true, style: { animationDelay: i * 0.05 + 's' } },
          isMood ? (emoji ? h('span.emoji', emoji) : null) : h('span.tag', reveal && isCorrect && q.type === 'mcq' ? '✓' : LETTERS[i]),
          h('span', label),
          counts ? h('span.count', q.type === 'mcq' ? c : `${Math.round((c / total) * 100)}%`) : null,
          bar);
      })));
    }
    return parts;
  }

  function renderQuestion(v) {
    reset();
    const q = v.question;
    const timerEl = q.timeLimit ? h('div.timer', h('b')) : h('div.pill', 'No time limit');
    live.progressText = h('div.progress-big');
    live.progressBar = h('div');
    const typeText = { mcq: 'Multiple choice', text: 'Type the answer', open: 'Open answer', poll: 'Poll', mood: 'Mood check' }[q.type];
    app.replaceChildren(
      topbar(v),
      h('div.host-grid',
        h('div.q-wrap', { style: { padding: 0 } },
          h('div.q-head', timerEl, h('div', { style: { flex: 1 } }, live.progressText, h('div.progress-bar', live.progressBar)),
            h('span.pill', typeText, q.anonymous ? ' · anonymous' : '')),
          questionBlock(v, { reveal: false }),
          q.type === 'text' || q.type === 'open'
            ? h('div.locked', h('div.big', '⌨️'), h('h2', 'Students are typing their answers…'))
            : null),
        h('div.side',
          h('div.control-card', h('h3', 'Question controls'),
            h('button.btn.primary', { onclick: () => act('host:close') }, '⏭ Stop & show results'),
            h('div.hint', 'Results appear automatically when time runs out or everyone has answered.')),
          lbControl(v),
          h('div.control-card', endButton()))));
    if (q.timeLimit && v.remainingMs != null) stopTimer = countdown(timerEl, v.remainingMs, q.timeLimit);
  }

  function renderReveal(v) {
    reset();
    const q = v.question;
    const r = v.results || {};
    const isLast = v.index + 1 >= v.total;
    const scored = q.type === 'mcq' || q.type === 'text';
    const main = [h('div.row',
      h('span.pill', `${r.answeredCount || 0} answered`),
      scored ? h('span.pill', `✅ ${r.correctCount || 0} correct`) : null,
      q.anonymous ? h('span.pill', '🔒 anonymous') : null), ...questionBlock(v, { reveal: true })];

    if (q.type === 'text') {
      main.push(h('div.board', h('h3', '✅ Accepted: ', q.acceptedAnswers.join(' / ')),
        r.textAnswers && r.textAnswers.length
          ? h('ol', r.textAnswers.map((t) => h('li', h('span.rank', t.correct ? '✓' : '✗'), h('span.nm', t.text), h('span.val', `${t.count}×`))))
          : h('div.empty', 'No answers')));
    }
    if (r.responses) {
      main.push(h('div.board', h('h3', q.type === 'mood' ? '💭 What’s on their minds' : '💬 Answers', ` (${r.responses.length})`),
        r.responses.length
          ? h('div.responses', r.responses.map((x, i) => h('div.resp', { style: { animationDelay: Math.min(i, 30) * 0.03 + 's' } },
              x.name ? h('div.by', x.name) : null, x.text)))
          : h('div.empty', 'No comments')));
    }

    const side = [];
    if (scored) {
      side.push(leaderboard({ title: `Fastest correct (top ${v.leaderboardSize})`, icon: '⚡', rows: r.fastest,
        valueOf: (x) => fmtTime(x.elapsedMs), emptyText: 'Nobody got this one right' }));
    }
    side.push(h('div.control-card',
      h('button.btn.go.big', { style: { width: '100%' }, onclick: () => act('host:next') }, isLast ? '🏁 Final results' : '▶ Next question'),
      h('button.btn.ghost', { onclick: () => act('host:mood') }, '💗 Quick mood check'),
      endButton()));
    side.push(lbControl(v));
    side.push(leaderboard({ title: 'Overall standings', icon: '📈', rows: v.overall, valueOf: (x) => x.score.toLocaleString() + ' pts' }));

    app.replaceChildren(topbar(v), h('div.host-grid', h('div.q-wrap', { style: { padding: 0 } }, main), h('div.side', side)));
    if (scored && r.fastest && r.fastest.length) beep('good');
  }

  function renderEnded(v) {
    reset();
    const top = v.overall || [];
    const podium = h('div.podium', [1, 0, 2].map((idx) => {
      const p = top[idx];
      if (!p) return null;
      return h(`div.step.p${idx + 1}`, h('div.who', p.name), h('div.score', p.score.toLocaleString(), ' pts'),
        h('div.block', ['🥇', '🥈', '🥉'][idx]));
    }));
    app.replaceChildren(topbar(v), h('div.q-wrap',
      h('div.big-msg', h('h1', '🏁 Final results')),
      top.length ? podium : h('div.big-msg', h('p', 'No players took part.')),
      h('div.host-grid', { style: { padding: 0 } },
        leaderboard({ title: `Top ${v.leaderboardSize}`, rows: top, valueOf: (x) => `${x.score.toLocaleString()} pts · ${x.correctCount} ✓` }),
        h('div.side', lbControl(v), h('div.control-card',
          h('button.btn.primary', { onclick: downloadCsv }, '⬇ Download all scores (CSV)'),
          h('a.btn.ghost', { href: '/admin' }, '← Back to dashboard'))))));
    confetti(6000);
  }

  function downloadCsv() {
    const rows = [...view.players].sort((a, b) => b.score - a.score);
    // Prefix values starting with = + - @ so spreadsheet apps don't run them as formulas.
    const cell = (s) => `"${String(s).replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"`;
    const csv = ['Rank,Name,Score,Correct answers',
      ...rows.map((p, i) => [i + 1, cell(p.name), p.score, p.correctCount].join(','))].join('\n');
    const a = h('a', { href: URL.createObjectURL(new Blob([csv], { type: 'text/csv' })), download: `${view.title.replace(/[^\w-]+/g, '_')}_results.csv` });
    document.body.append(a);
    a.click();
    a.remove();
  }
})();
