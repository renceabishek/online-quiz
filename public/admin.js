// Professor dashboard: sign in, build quizzes, launch a live session.
/* global QZ, document, window, localStorage, fetch, FormData, Blob, URL, FileReader */
(function () {
  'use strict';
  const { h, toast, LETTERS, bubbles } = QZ;
  bubbles();
  const app = document.getElementById('app');
  const TOKEN_KEY = 'quizblast.admin';

  const TYPES = [
    { id: 'mcq', label: '✅ Multiple choice', hint: 'Students pick one option. Fastest correct answers win.' },
    { id: 'text', label: '⌨️ Type the answer', hint: 'Students type a short answer; it is checked against your accepted answers (case and punctuation ignored).' },
    { id: 'open', label: '💬 Open answer', hint: 'Free paragraph answers, shown on your screen. Not scored.' },
    { id: 'poll', label: '📊 Poll', hint: 'Opinion question with no right answer. Not scored.' },
    { id: 'mood', label: '💗 Mood check', hint: 'How is the class feeling? Always anonymous, not scored.' },
  ];
  const MOOD_DEFAULTS = ['🤩 Excited', '🙂 Good', '😐 Okay', '😴 Bored', '😟 Stressed', '🥺 Lonely'];

  const token = () => localStorage.getItem(TOKEN_KEY);

  async function api(method, url, body, isForm) {
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token()}`,
        ...(body && !isForm ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      localStorage.removeItem(TOKEN_KEY);
      showLogin('Your session expired, please sign in again.');
      throw new Error('unauthorized');
    }
    if (!res.ok) throw new Error(data.error || 'Request failed');
    return data;
  }

  function topbar(extra) {
    return h('div.topbar',
      h('a.brand', { href: '/admin' }, h('span.logo', '⚡'), 'QuizBlast ', h('span', { style: { opacity: 0.7, fontWeight: 600 } }, '· Professor')),
      h('div.meta', extra,
        token() ? h('button.btn.ghost.on-dark.small', { onclick: async () => {
          try { await api('POST', '/api/admin/logout'); } catch (_) { /* ignore */ }
          localStorage.removeItem(TOKEN_KEY);
          showLogin();
        } }, 'Sign out') : null));
  }

  // ---------- login ----------
  function showLogin(msg) {
    const pw = h('input.input', { type: 'password', placeholder: 'Admin password', autocomplete: 'current-password' });
    const err = h('div.error-text', msg || '');
    const btn = h('button.btn.primary.big', { type: 'submit', style: { width: '100%', marginTop: '16px' } }, 'Sign in');
    app.replaceChildren(topbar(), h('div.center-wrap', h('form.card.join-card', {
      onsubmit: async (e) => {
        e.preventDefault();
        btn.disabled = true;
        err.textContent = '';
        try {
          const res = await fetch('/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw.value }) });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || 'Sign in failed');
          localStorage.setItem(TOKEN_KEY, data.token);
          route();
        } catch (ex) {
          err.textContent = ex.message;
        } finally {
          btn.disabled = false;
        }
      } },
    h('div', { style: { fontSize: '48px' } }, '🎓'),
    h('h1', 'Professor sign in'),
    h('p.muted', 'Create quizzes and run them live for your class.'),
    pw, btn, err)));
    pw.focus();
  }

  // ---------- dashboard ----------
  async function showDashboard() {
    app.replaceChildren(topbar(), h('div.admin-wrap', h('h2.on-dark', 'Loading…')));
    let quizzes;
    try {
      quizzes = await api('GET', '/api/quizzes');
    } catch (e) {
      if (e.message !== 'unauthorized') toast(e.message, true);
      return;
    }
    const importInput = h('input', { type: 'file', accept: 'application/json,.json', hidden: true, onchange: async () => {
      const file = importInput.files[0];
      if (!file) return;
      try {
        const data = JSON.parse(await file.text());
        const list = Array.isArray(data) ? data : [data];
        for (const q of list) await api('POST', '/api/quizzes', q);
        toast(`Imported ${list.length} quiz${list.length > 1 ? 'zes' : ''}`);
        showDashboard();
      } catch (e) {
        toast('Import failed: ' + e.message, true);
      }
    } });

    const header = h('div.row', { style: { margin: '10px 0 18px' } },
      h('h2.on-dark', { style: { margin: 0 } }, 'Your quizzes'), h('div.spacer'),
      importInput,
      h('button.btn.ghost.on-dark', { onclick: () => importInput.click() }, '⬆ Import'),
      h('button.btn.primary', { onclick: () => go('#/new') }, '＋ New quiz'));

    const body = quizzes.length
      ? h('div.quiz-list', quizzes.map((q) => h('div.card.quiz-card',
          h('h3', q.title),
          q.description ? h('div.muted', q.description) : null,
          h('div.row', h('span.pill.light', `${q.questionCount} question${q.questionCount === 1 ? '' : 's'}`),
            h('span.muted', { style: { fontSize: '13px' } }, 'Edited ' + new Date(q.updatedAt).toLocaleString())),
          h('div.actions',
            h('button.btn.go', { disabled: q.questionCount === 0, title: q.questionCount ? '' : 'Add questions first',
              onclick: () => (window.location.href = `/host?quiz=${encodeURIComponent(q.id)}`) }, '▶ Launch live'),
            h('button.btn.ghost.small', { onclick: () => go(`#/edit/${q.id}`) }, '✏️ Edit'),
            h('button.btn.ghost.small', { onclick: () => duplicate(q.id) }, '⧉ Copy'),
            h('button.btn.ghost.small', { onclick: () => exportQuiz(q.id) }, '⬇ Export'),
            h('button.btn.ghost.small', { onclick: () => remove(q) }, '🗑')))))
      : h('div.empty-state', h('div.big', '📝'), h('h2', 'No quizzes yet'),
          h('p', 'Create your first quiz: multiple choice, typed answers, polls, mood checks, with images, audio or video.'),
          h('button.btn.primary.big', { onclick: () => go('#/new') }, '＋ Create a quiz'));

    app.replaceChildren(topbar(), h('div.admin-wrap', header, body));
  }

  async function duplicate(id) {
    try {
      const q = await api('GET', `/api/quizzes/${id}`);
      await api('POST', '/api/quizzes', { ...q, title: q.title + ' (copy)' });
      showDashboard();
    } catch (e) {
      toast(e.message, true);
    }
  }

  async function exportQuiz(id) {
    try {
      const q = await api('GET', `/api/quizzes/${id}`);
      const blob = new Blob([JSON.stringify(q, null, 2)], { type: 'application/json' });
      const a = h('a', { href: URL.createObjectURL(blob), download: q.title.replace(/[^\w-]+/g, '_') + '.json' });
      document.body.append(a);
      a.click();
      a.remove();
    } catch (e) {
      toast(e.message, true);
    }
  }

  async function remove(q) {
    if (!window.confirm(`Delete "${q.title}"? This cannot be undone.`)) return;
    try {
      await api('DELETE', `/api/quizzes/${q.id}`);
      showDashboard();
    } catch (e) {
      toast(e.message, true);
    }
  }

  // ---------- editor ----------
  let model = null;
  let dirty = false;
  const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

  function blankQuestion(type = 'mcq') {
    const q = { id: uid(), type, prompt: '', media: null, timeLimit: 20, points: 1000, anonymous: false, allowComment: true,
      options: [], correct: [], acceptedAnswers: [] };
    setType(q, type);
    return q;
  }

  function setType(q, type) {
    q.type = type;
    if (type === 'mood') {
      q.options = MOOD_DEFAULTS.map((text) => ({ id: uid(), text }));
      if (!q.prompt) q.prompt = 'How are you feeling right now?';
      q.timeLimit = q.timeLimit || 30;
    } else if ((type === 'mcq' || type === 'poll') && q.options.length < 2) {
      q.options = [0, 1, 2, 3].map(() => ({ id: uid(), text: '' }));
    }
    if (type === 'mcq' && q.options.length && !q.correct.length) q.correct = [];
  }

  async function showEditor(id) {
    if (id) {
      try {
        model = await api('GET', `/api/quizzes/${id}`);
      } catch (e) {
        if (e.message !== 'unauthorized') toast(e.message, true);
        return go('#/');
      }
    } else {
      model = { title: '', description: '', leaderboardSize: 5, questions: [blankQuestion('mcq')] };
    }
    dirty = false;
    renderEditor();
  }

  const touch = () => (dirty = true);

  function renderEditor() {
    const scrollY = window.scrollY;
    const titleIn = h('input.input', { value: model.title, placeholder: 'e.g. Biology 101: Week 3 check-in', maxLength: 200,
      oninput: (e) => { model.title = e.target.value; touch(); } });
    const descIn = h('textarea.input', { value: model.description || '', rows: 2, maxLength: 1000, placeholder: 'Optional notes for yourself',
      oninput: (e) => { model.description = e.target.value; touch(); } });
    const lbIn = h('input.input', { type: 'number', min: 1, max: 50, value: model.leaderboardSize,
      oninput: (e) => { model.leaderboardSize = Number(e.target.value); touch(); } });

    const settings = h('div.card',
      h('label.field', 'Quiz title'), titleIn,
      h('label.field', 'Description'), descIn,
      h('label.field', 'Leaderboard size (students shown per question)'), lbIn,
      h('div.hint', 'Shows the N fastest students who answered correctly. You can also change it live during the quiz.'));

    const questions = model.questions.map((q, i) => questionCard(q, i));

    const addRow = h('div.row', { style: { marginTop: '18px' } },
      ...TYPES.map((t) => h('button.btn.ghost.on-dark.small', { onclick: () => {
        model.questions.push(blankQuestion(t.id));
        touch();
        renderEditor();
        window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
      } }, '＋ ', t.label)));

    const saveBtn = h('button.btn.primary', { onclick: () => save(false) }, '💾 Save');
    const saveLaunch = h('button.btn.go', { onclick: () => save(true) }, '▶ Save & launch');
    app.replaceChildren(
      topbar(),
      h('div.admin-wrap',
        h('div.row', { style: { margin: '10px 0 18px' } },
          h('button.btn.ghost.on-dark.small', { onclick: () => {
            if (dirty && !window.confirm('Leave without saving?')) return;
            dirty = false;
            go('#/');
          } }, '← Back'),
          h('h2.on-dark', { style: { margin: 0 } }, model.id ? 'Edit quiz' : 'New quiz')),
        settings,
        questions,
        addRow,
        h('div.sticky-bar', h('span', { style: { color: '#fff', alignSelf: 'center', marginRight: 'auto' } },
          `${model.questions.length} question${model.questions.length === 1 ? '' : 's'}`), saveBtn, saveLaunch)));
    window.scrollTo(0, scrollY);
  }

  function questionCard(q, i) {
    const typeInfo = TYPES.find((t) => t.id === q.type);
    const card = h('div.card.q-card', h('div.q-num', i + 1));

    const tabs = h('div.type-tabs', TYPES.map((t) => h('button', { type: 'button', class: t.id === q.type ? 'on' : '',
      onclick: () => {
        if (t.id === q.type) return;
        setType(q, t.id);
        touch();
        renderEditor();
      } }, t.label)));

    const tools = h('div.row', { style: { marginLeft: 'auto' } },
      h('button.icon-btn', { title: 'Move up', disabled: i === 0, onclick: () => move(i, -1) }, '↑'),
      h('button.icon-btn', { title: 'Move down', disabled: i === model.questions.length - 1, onclick: () => move(i, 1) }, '↓'),
      h('button.icon-btn', { title: 'Duplicate', onclick: () => {
        const copy = JSON.parse(JSON.stringify(q));
        copy.id = uid();
        copy.options.forEach((o) => {
          const newId = uid();
          if (copy.correct.includes(o.id)) copy.correct = copy.correct.map((c) => (c === o.id ? newId : c));
          o.id = newId;
        });
        model.questions.splice(i + 1, 0, copy);
        touch();
        renderEditor();
      } }, '⧉'),
      h('button.icon-btn', { title: 'Delete question', onclick: () => {
        model.questions.splice(i, 1);
        touch();
        renderEditor();
      } }, '🗑'));

    card.append(h('div.row', tabs, tools), h('div.hint', typeInfo.hint));

    card.append(
      h('label.field', 'Question'),
      h('textarea.input', { value: q.prompt, rows: 2, maxLength: 2000, placeholder: 'Type your question (or just use a picture / audio / video below)',
        oninput: (e) => { q.prompt = e.target.value; touch(); } }),
      mediaEditor(q),
    );

    if (q.type === 'mcq' || q.type === 'poll' || q.type === 'mood') card.append(optionsEditor(q));

    if (q.type === 'text') {
      card.append(
        h('label.field', 'Accepted answers (one per line)'),
        h('textarea.input', { value: q.acceptedAnswers.join('\n'), rows: 3, placeholder: 'Mitochondria\nThe mitochondria',
          oninput: (e) => { q.acceptedAnswers = e.target.value.split('\n').map((s) => s.trim()).filter(Boolean); touch(); } }),
        h('div.hint', 'Capital letters, accents, extra spaces and punctuation are ignored when checking.'));
    }

    const scored = q.type === 'mcq' || q.type === 'text';
    card.append(h('div.grid-3',
      h('div', h('label.field', 'Time limit (seconds, 0 = no limit)'),
        h('input.input', { type: 'number', min: 0, max: 600, value: q.timeLimit, oninput: (e) => { q.timeLimit = Number(e.target.value); touch(); } })),
      scored ? h('div', h('label.field', 'Points (max, faster = more)'),
        h('input.input', { type: 'number', min: 0, max: 10000, step: 100, value: q.points, oninput: (e) => { q.points = Number(e.target.value); touch(); } })) : null));

    if (q.type === 'poll' || q.type === 'open') {
      card.append(h('label.switch', h('input', { type: 'checkbox', checked: q.anonymous, onchange: (e) => { q.anonymous = e.target.checked; touch(); } }),
        '🔒 Anonymous: hide who answered what'));
    }
    if (q.type === 'mood') {
      card.append(h('label.switch', h('input', { type: 'checkbox', checked: q.allowComment !== false, onchange: (e) => { q.allowComment = e.target.checked; touch(); } }),
        '💬 Let students add “What’s on your mind?” (anonymous)'));
    }
    return card;
  }

  function move(i, d) {
    const [q] = model.questions.splice(i, 1);
    model.questions.splice(i + d, 0, q);
    touch();
    renderEditor();
  }

  function optionsEditor(q) {
    const wrap = h('div', h('label.field', q.type === 'mcq' ? 'Options (mark the correct one)' : 'Options'));
    q.options.forEach((o, idx) => {
      const isCorrect = q.correct.includes(o.id);
      wrap.append(h('div.opt-edit',
        h('span.sw', { style: { background: `var(--o${idx})` } }),
        h('input.input', { value: o.text, maxLength: 300, placeholder: q.type === 'mood' ? '😀 Feeling' : `Option ${LETTERS[idx]}`,
          oninput: (e) => { o.text = e.target.value; touch(); } }),
        q.type === 'mcq' ? h('button.correct-toggle', { type: 'button', class: isCorrect ? 'on' : '', onclick: () => {
          q.correct = isCorrect ? q.correct.filter((c) => c !== o.id) : [...q.correct, o.id];
          touch();
          renderEditor();
        } }, isCorrect ? '✓ Correct' : 'Mark correct') : null,
        h('button.icon-btn', { type: 'button', title: 'Remove option', disabled: q.options.length <= 2, onclick: () => {
          q.options.splice(idx, 1);
          q.correct = q.correct.filter((c) => c !== o.id);
          touch();
          renderEditor();
        } }, '✕')));
    });
    if (q.options.length < 8) {
      wrap.append(h('button.btn.ghost.small', { type: 'button', style: { marginTop: '10px' }, onclick: () => {
        q.options.push({ id: uid(), text: '' });
        touch();
        renderEditor();
      } }, '＋ Add option'));
    }
    if (q.type === 'mcq') wrap.append(h('div.hint', 'If several options are marked correct, any of them counts.'));
    return wrap;
  }

  function mediaEditor(q) {
    const wrap = h('div');
    const fileIn = h('input', { type: 'file', accept: 'image/*,audio/*,video/*', hidden: true });
    const status = h('span.muted');
    fileIn.addEventListener('change', async () => {
      const file = fileIn.files[0];
      if (!file) return;
      status.textContent = 'Uploading… 0%';
      try {
        const res = await uploadWithProgress(file, (p) => (status.textContent = `Uploading… ${p}%`));
        q.media = { kind: res.kind, url: res.url };
        touch();
        renderEditor();
      } catch (e) {
        status.textContent = '';
        toast(e.message, true);
      }
    });
    const urlKind = h('select.input', { style: { width: '120px' } },
      ['image', 'audio', 'video'].map((k) => h('option', { value: k }, k)));
    const urlIn = h('input.input', { placeholder: 'https://… link to an image, audio or video file' });

    wrap.append(h('label.field', 'Media (optional): picture, audio or video'));
    if (q.media) {
      const prev = QZ.renderMedia(q.media);
      wrap.append(h('div.media-preview', prev),
        h('button.btn.ghost.small', { type: 'button', style: { marginTop: '8px' }, onclick: () => { q.media = null; touch(); renderEditor(); } }, '✕ Remove media'));
    } else {
      wrap.append(
        h('div.row', fileIn,
          h('button.btn.ghost.small', { type: 'button', onclick: () => fileIn.click() }, '📎 Upload file'),
          status),
        h('div.row', { style: { marginTop: '8px' } }, urlKind, h('div', { style: { flex: 1, minWidth: '200px' } }, urlIn),
          h('button.btn.ghost.small', { type: 'button', onclick: () => {
            const url = urlIn.value.trim();
            if (!/^https?:\/\//i.test(url)) return toast('Paste a full link starting with https://', true);
            q.media = { kind: urlKind.value, url };
            touch();
            renderEditor();
          } }, 'Use link')));
    }
    return wrap;
  }

  function uploadWithProgress(file, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new window.XMLHttpRequest();
      const fd = new FormData();
      fd.append('file', file);
      xhr.open('POST', '/api/upload');
      xhr.setRequestHeader('Authorization', `Bearer ${token()}`);
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
      xhr.onload = () => {
        let data = {};
        try { data = JSON.parse(xhr.responseText); } catch (_) { /* ignore */ }
        if (xhr.status === 200) resolve(data);
        else reject(new Error(data.error || 'Upload failed'));
      };
      xhr.onerror = () => reject(new Error('Upload failed'));
      xhr.send(fd);
    });
  }

  async function save(launch) {
    try {
      const saved = model.id ? await api('PUT', `/api/quizzes/${model.id}`, model) : await api('POST', '/api/quizzes', model);
      model = saved;
      dirty = false;
      if (launch) {
        window.location.href = `/host?quiz=${encodeURIComponent(saved.id)}`;
        return;
      }
      toast('Saved ✓');
      if (window.location.hash !== `#/edit/${saved.id}`) {
        window.history.replaceState(null, '', `#/edit/${saved.id}`);
      }
      renderEditor();
    } catch (e) {
      if (e.message !== 'unauthorized') toast(e.message, true);
    }
  }

  window.addEventListener('beforeunload', (e) => {
    if (dirty) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  // ---------- routing ----------
  function go(hash) {
    window.location.hash = hash;
  }

  function route() {
    if (!token()) return showLogin();
    const hash = window.location.hash;
    const m = /^#\/edit\/(.+)$/.exec(hash);
    if (m) return showEditor(decodeURIComponent(m[1]));
    if (hash === '#/new') return showEditor(null);
    return showDashboard();
  }

  window.addEventListener('hashchange', () => {
    if (dirty && !window.confirm('Leave without saving?')) return;
    dirty = false;
    route();
  });
  route();
})();
