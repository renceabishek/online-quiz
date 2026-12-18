'use strict';
// One live run of a quiz. Holds players, the current question, answers and
// scores, and produces the views sent to the host screen and to each student.
// It knows nothing about sockets: the server listens to onChange and pushes.

const crypto = require('crypto');
const { moodQuestion } = require('./validate');

const MAX_PLAYERS = 500;
const ALL_ANSWERED_DELAY_MS = 800; // short pause before auto-reveal, for drama
const TIME_GRACE_MS = 400; // late packets still count right at the buzzer

function normalizeText(s) {
  return String(s || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const nsToMs = (ns) => Number(ns) / 1e6;

class GameError extends Error {}

class GameSession {
  constructor({ code, quiz, onChange = () => {}, hrtime = process.hrtime.bigint, now = Date.now }) {
    this.code = code;
    this.quizId = quiz.id;
    this.title = quiz.title;
    this.questions = quiz.questions.map((q) => ({ ...q }));
    this.leaderboardSize = quiz.leaderboardSize || 5;
    this.onChange = onChange;
    this.hrtime = hrtime;
    this.now = now;
    this.createdAt = now();
    this.lastActivity = this.createdAt;

    this.state = 'lobby'; // lobby | question | reveal | ended
    this.index = -1;
    this.players = new Map(); // playerId -> player
    this.banned = new Set();
    this.round = null; // live data of the current question
    this.timer = null;
  }

  // ---------- players ----------

  join(name, playerId) {
    this.touch();
    const cleanName = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 24);
    if (playerId && this.banned.has(playerId)) throw new GameError('You were removed from this quiz');
    const existing = playerId && this.players.get(playerId);
    if (existing) {
      existing.connected = true;
      return existing;
    }
    if (this.state === 'ended') throw new GameError('This quiz has already finished');
    if (!cleanName) throw new GameError('Please enter your name');
    const taken = [...this.players.values()].some(
      (p) => p.name.toLowerCase() === cleanName.toLowerCase(),
    );
    if (taken) throw new GameError('That name is already taken, try another one');
    if (this.players.size >= MAX_PLAYERS) throw new GameError('This quiz is full');

    const player = {
      id: crypto.randomUUID(),
      name: cleanName,
      score: 0,
      correctCount: 0,
      correctTimeNs: 0n, // sum of answer times on correct answers: tie-breaker
      connected: true,
      joinedAt: this.now(),
    };
    this.players.set(player.id, player);
    this.onChange('players');
    return player;
  }

  setConnected(playerId, connected) {
    const p = this.players.get(playerId);
    if (!p) return;
    p.connected = connected;
    this.onChange('players');
    if (!connected) this.maybeAllAnswered();
  }

  kick(playerId) {
    if (!this.players.delete(playerId)) return false;
    this.banned.add(playerId);
    this.onChange('players');
    this.maybeAllAnswered();
    return true;
  }

  // ---------- flow ----------

  start() {
    if (this.state !== 'lobby') throw new GameError('Quiz already started');
    if (this.questions.length === 0) throw new GameError('This quiz has no questions');
    this.openQuestion(0);
  }

  next() {
    if (this.state === 'question') throw new GameError('Close the current question first');
    if (this.state === 'ended') throw new GameError('Quiz has ended');
    const nextIndex = this.index + 1;
    if (nextIndex >= this.questions.length) return this.end();
    this.openQuestion(nextIndex);
  }

  /** Ad-hoc anonymous mood check, run right now, then the quiz carries on. */
  moodCheck() {
    if (this.state === 'question') throw new GameError('Wait until the current question is closed');
    if (this.state === 'ended') throw new GameError('Quiz has ended');
    const q = moodQuestion();
    this.questions.splice(this.index + 1, 0, q);
    this.openQuestion(this.index + 1);
  }

  openQuestion(index) {
    this.touch();
    this.clearTimer();
    this.state = 'question';
    this.index = index;
    const q = this.questions[index];
    this.round = {
      questionId: q.id,
      startNs: this.hrtime(),
      startedAt: this.now(),
      endsAt: q.timeLimit > 0 ? this.now() + q.timeLimit * 1000 : null,
      answers: new Map(), // playerId -> answer (names kept out for anonymous questions)
      anonymousResponses: [],
      results: null,
    };
    if (q.timeLimit > 0) {
      this.timer = setTimeout(() => this.closeQuestion(), q.timeLimit * 1000 + TIME_GRACE_MS);
    }
    this.onChange('phase');
  }

  closeQuestion() {
    if (this.state !== 'question') return;
    this.clearTimer();
    this.state = 'reveal';
    this.round.results = this.computeResults();
    this.onChange('phase');
  }

  end() {
    this.clearTimer();
    if (this.state === 'question') this.round.results = this.computeResults();
    this.state = 'ended';
    this.onChange('phase');
  }

  setLeaderboardSize(n) {
    const v = Number.parseInt(n, 10);
    if (!Number.isFinite(v) || v < 1 || v > 50) throw new GameError('Leaderboard size must be 1 to 50');
    this.leaderboardSize = v;
    this.onChange('phase');
  }

  clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  touch() {
    this.lastActivity = this.now();
  }

  destroy() {
    this.clearTimer();
  }

  get currentQuestion() {
    return this.index >= 0 ? this.questions[this.index] : null;
  }

  // ---------- answers ----------

  /**
   * Records a student's answer. Timing is measured on the server with a
   * nanosecond monotonic clock from the moment the question opened, so a
   * student cannot fake a faster time from their browser.
   */
  submitAnswer(playerId, questionId, value) {
    const receivedNs = this.hrtime();
    const player = this.players.get(playerId);
    if (!player) throw new GameError('You are not in this quiz');
    if (this.state !== 'question') throw new GameError('Time is up for this question');
    const q = this.currentQuestion;
    if (questionId !== q.id) throw new GameError('That question is no longer open');
    if (this.round.answers.has(playerId)) throw new GameError('You already answered');

    const elapsedNs = receivedNs - this.round.startNs;
    const answer = { elapsedNs, correct: null, points: 0 };

    if (q.type === 'mcq' || q.type === 'poll') {
      const optionId = String(value || '');
      if (!q.options.some((o) => o.id === optionId)) throw new GameError('Pick one of the options');
      answer.optionId = optionId;
      if (q.type === 'mcq') answer.correct = q.correct.includes(optionId);
    } else if (q.type === 'mood') {
      const optionId = String((value && value.optionId) || '');
      if (!q.options.some((o) => o.id === optionId)) throw new GameError('Pick how you feel');
      answer.optionId = optionId;
      const comment = String((value && value.comment) || '').trim().slice(0, 500);
      if (comment && q.allowComment) this.round.anonymousResponses.push(comment);
    } else if (q.type === 'text') {
      const text = String(value || '').trim().slice(0, 300);
      if (!text) throw new GameError('Type an answer first');
      answer.text = text;
      const norm = normalizeText(text);
      answer.correct = q.acceptedAnswers.some((a) => normalizeText(a) === norm);
    } else if (q.type === 'open') {
      const text = String(value || '').trim().slice(0, 2000);
      if (!text) throw new GameError('Type an answer first');
      if (q.anonymous) this.round.anonymousResponses.push(text);
      else answer.text = text;
    }

    if (answer.correct) {
      answer.points = this.scoreFor(q, elapsedNs);
      player.score += answer.points;
      player.correctCount += 1;
      player.correctTimeNs += elapsedNs;
    }

    // Anonymous questions: keep only "this player answered", not who said what.
    if (q.anonymous) {
      this.round.answers.set(playerId, { elapsedNs, anonymous: true, optionId: answer.optionId });
    } else {
      this.round.answers.set(playerId, answer);
    }

    this.onChange('progress');
    this.maybeAllAnswered();
    return { elapsedMs: nsToMs(elapsedNs) };
  }

  scoreFor(q, elapsedNs) {
    if (!q.points) return 0;
    if (!q.timeLimit) return q.points;
    // Kahoot-style: a correct answer is worth 50%..100% of the points, faster = more.
    const fraction = Math.min(1, nsToMs(elapsedNs) / (q.timeLimit * 1000));
    return Math.round(q.points * (1 - fraction / 2));
  }

  maybeAllAnswered() {
    if (this.state !== 'question') return;
    const connected = [...this.players.values()].filter((p) => p.connected);
    if (connected.length === 0) return;
    if (connected.every((p) => this.round.answers.has(p.id))) {
      this.clearTimer();
      const roundAtCheck = this.round;
      this.timer = setTimeout(() => {
        if (this.round === roundAtCheck) this.closeQuestion();
      }, ALL_ANSWERED_DELAY_MS);
    }
  }

  // ---------- results ----------

  computeResults() {
    const q = this.currentQuestion;
    const answers = [...this.round.answers.entries()];
    const results = {
      questionId: q.id,
      answeredCount: answers.length,
      playerCount: this.players.size,
      optionCounts: null,
      correctCount: 0,
      fastest: [], // every correct answer, fastest first: sliced to leaderboardSize in views
      textAnswers: null,
      responses: null,
    };

    if (q.options.length) {
      const counts = new Map(q.options.map((o) => [o.id, 0]));
      for (const [, a] of answers) if (counts.has(a.optionId)) counts.set(a.optionId, counts.get(a.optionId) + 1);
      results.optionCounts = q.options.map((o) => ({ id: o.id, count: counts.get(o.id) }));
    }

    if (q.type === 'mcq' || q.type === 'text') {
      const correct = answers
        .filter(([, a]) => a.correct)
        .sort(([, a], [, b]) => (a.elapsedNs < b.elapsedNs ? -1 : a.elapsedNs > b.elapsedNs ? 1 : 0));
      results.correctCount = correct.length;
      results.fastest = correct.map(([pid, a]) => ({
        playerId: pid,
        elapsedNs: a.elapsedNs.toString(),
        elapsedMs: nsToMs(a.elapsedNs),
        points: a.points,
      }));
    }

    if (q.type === 'text') {
      const groups = new Map();
      for (const [, a] of answers) {
        const key = normalizeText(a.text);
        const g = groups.get(key) || { text: a.text, count: 0, correct: a.correct };
        g.count += 1;
        groups.set(key, g);
      }
      results.textAnswers = [...groups.values()].sort((a, b) => b.count - a.count).slice(0, 10);
    }

    if (q.type === 'open') {
      results.responses = q.anonymous
        ? this.round.anonymousResponses.map((text) => ({ name: null, text }))
        : answers.map(([pid, a]) => ({ name: (this.players.get(pid) || {}).name || '?', text: a.text }));
    }
    if (q.type === 'mood') {
      results.responses = this.round.anonymousResponses.map((text) => ({ name: null, text }));
    }
    return results;
  }

  standings() {
    return [...this.players.values()].sort(
      (a, b) =>
        b.score - a.score ||
        b.correctCount - a.correctCount ||
        (a.correctTimeNs < b.correctTimeNs ? -1 : a.correctTimeNs > b.correctTimeNs ? 1 : 0) ||
        a.joinedAt - b.joinedAt,
    );
  }

  // ---------- views ----------

  remainingMs() {
    if (this.state !== 'question' || !this.round.endsAt) return null;
    return Math.max(0, this.round.endsAt - this.now());
  }

  publicQuestion(q, { withAnswers }) {
    if (!q) return null;
    const base = {
      id: q.id,
      type: q.type,
      prompt: q.prompt,
      media: q.media,
      timeLimit: q.timeLimit,
      points: q.points,
      anonymous: q.anonymous,
      allowComment: q.allowComment,
      options: q.options.map((o) => ({ id: o.id, text: o.text })),
    };
    if (withAnswers) {
      base.correct = q.correct;
      base.acceptedAnswers = q.acceptedAnswers;
    }
    return base;
  }

  fastestView(results) {
    return results.fastest.slice(0, this.leaderboardSize).map((f, i) => ({
      rank: i + 1,
      playerId: f.playerId,
      name: (this.players.get(f.playerId) || { name: '(left)' }).name,
      elapsedMs: f.elapsedMs,
      elapsedNs: f.elapsedNs,
      points: f.points,
    }));
  }

  overallView(standings) {
    return standings.slice(0, this.leaderboardSize).map((p, i) => ({
      rank: i + 1,
      playerId: p.id,
      name: p.name,
      score: p.score,
      correctCount: p.correctCount,
    }));
  }

  hostView() {
    const q = this.currentQuestion;
    const standings = this.standings();
    const view = {
      role: 'host',
      code: this.code,
      title: this.title,
      state: this.state,
      index: this.index,
      total: this.questions.length,
      leaderboardSize: this.leaderboardSize,
      players: [...this.players.values()]
        .sort((a, b) => a.joinedAt - b.joinedAt)
        .map((p) => ({ id: p.id, name: p.name, score: p.score, correctCount: p.correctCount, connected: p.connected })),
      question: this.state === 'lobby' ? null : this.publicQuestion(q, { withAnswers: true }),
      remainingMs: this.remainingMs(),
      answeredCount: this.round ? this.round.answers.size : 0,
      overall: this.overallView(standings),
      results: null,
    };
    if (this.round && this.round.results && this.state !== 'question') {
      const r = this.round.results;
      view.results = {
        ...r,
        fastest: this.fastestView(r),
      };
    }
    return view;
  }

  playerView(playerId) {
    const player = this.players.get(playerId);
    if (!player) return null;
    const q = this.currentQuestion;
    const standings = this.standings();
    const rank = standings.findIndex((p) => p.id === playerId) + 1;
    const answer = this.round && this.round.answers.get(playerId);
    const showAnswers = this.state === 'reveal' || this.state === 'ended';

    const view = {
      role: 'player',
      code: this.code,
      title: this.title,
      state: this.state,
      index: this.index,
      total: this.questions.length,
      playerCount: this.players.size,
      leaderboardSize: this.leaderboardSize,
      you: { id: player.id, name: player.name, score: player.score, rank, correctCount: player.correctCount },
      question: this.state === 'lobby' ? null : this.publicQuestion(q, { withAnswers: showAnswers }),
      remainingMs: this.remainingMs(),
      myAnswer: answer ? { answered: true, elapsedMs: nsToMs(answer.elapsedNs) } : { answered: false },
      reveal: null,
      overall: showAnswers ? this.overallView(standings) : null,
    };

    if (showAnswers && this.round && this.round.results) {
      const r = this.round.results;
      const fastIdx = r.fastest.findIndex((f) => f.playerId === playerId);
      view.reveal = {
        optionCounts: r.optionCounts,
        answeredCount: r.answeredCount,
        correctCount: r.correctCount,
        fastest: this.fastestView(r),
        mine: answer
          ? {
              answered: true,
              correct: answer.correct,
              points: answer.points || 0,
              elapsedMs: nsToMs(answer.elapsedNs),
              fastestRank: fastIdx >= 0 ? fastIdx + 1 : null,
              optionId: answer.optionId || null,
            }
          : { answered: false },
      };
    }
    return view;
  }
}

module.exports = { GameSession, GameError, normalizeText };
