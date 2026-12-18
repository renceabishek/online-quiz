'use strict';
// Turns whatever the admin editor (or an imported JSON file) sends into a
// well-formed quiz, so the live game code can trust its shape.

const crypto = require('crypto');

const QUESTION_TYPES = ['mcq', 'text', 'open', 'poll', 'mood'];
const MEDIA_KINDS = ['image', 'audio', 'video'];

const DEFAULT_MOOD_OPTIONS = [
  '🤩 Excited',
  '🙂 Good',
  '😐 Okay',
  '😴 Bored',
  '😟 Stressed',
  '🥺 Lonely',
];

class ValidationError extends Error {}

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function clampInt(v, min, max, fallback) {
  const n = Number.parseInt(v, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function normalizeMedia(m) {
  if (!m || typeof m !== 'object') return null;
  const kind = MEDIA_KINDS.includes(m.kind) ? m.kind : null;
  const url = str(m.url, 2000);
  if (!kind || !url) return null;
  // Only our own uploads, built-in sample media or http(s) links: never javascript: or data: URLs.
  if (!/^\/(uploads|samples)\/[\w./-]+$/.test(url) && !/^https?:\/\//i.test(url)) return null;
  if (url.includes('..')) return null;
  return { kind, url };
}

function normalizeQuestion(q, i) {
  if (!q || typeof q !== 'object') throw new ValidationError(`Question ${i + 1} is invalid`);
  const type = QUESTION_TYPES.includes(q.type) ? q.type : 'mcq';
  const out = {
    id: str(q.id, 64) || crypto.randomUUID(),
    type,
    prompt: str(q.prompt, 2000),
    media: normalizeMedia(q.media),
    timeLimit: clampInt(q.timeLimit, 0, 600, 20), // seconds, 0 = no limit
    points: clampInt(q.points, 0, 10000, 1000),
    anonymous: false,
    options: [],
    correct: [],
    acceptedAnswers: [],
    allowComment: false,
  };

  if (!out.prompt && !out.media) {
    throw new ValidationError(`Question ${i + 1} needs a prompt or media`);
  }

  if (type === 'mcq' || type === 'poll' || type === 'mood') {
    let options = Array.isArray(q.options) ? q.options : [];
    if (type === 'mood' && options.length === 0) {
      options = DEFAULT_MOOD_OPTIONS.map((text) => ({ text }));
    }
    out.options = options
      .map((o) => ({ id: str(o && o.id, 64) || crypto.randomUUID(), text: str(o && o.text, 300) }))
      .filter((o) => o.text)
      .slice(0, 8);
    if (out.options.length < 2) {
      throw new ValidationError(`Question ${i + 1} needs at least 2 options`);
    }
  }

  if (type === 'mcq') {
    const ids = new Set(out.options.map((o) => o.id));
    out.correct = (Array.isArray(q.correct) ? q.correct : []).filter((id) => ids.has(id));
    if (out.correct.length === 0) {
      throw new ValidationError(`Question ${i + 1}: mark at least one correct option`);
    }
  }

  if (type === 'text') {
    out.acceptedAnswers = (Array.isArray(q.acceptedAnswers) ? q.acceptedAnswers : [])
      .map((a) => str(a, 300))
      .filter(Boolean)
      .slice(0, 20);
    if (out.acceptedAnswers.length === 0) {
      throw new ValidationError(`Question ${i + 1}: add at least one accepted answer`);
    }
  }

  // Polls, mood checks and open answers are not scored.
  if (type === 'poll' || type === 'mood' || type === 'open') out.points = 0;
  if (type === 'poll' || type === 'open') out.anonymous = Boolean(q.anonymous);
  if (type === 'mood') {
    out.anonymous = true; // mood checks are always anonymous
    out.allowComment = q.allowComment !== false;
  }

  return out;
}

function normalizeQuiz(input) {
  if (!input || typeof input !== 'object') throw new ValidationError('Quiz is invalid');
  const title = str(input.title, 200);
  if (!title) throw new ValidationError('Quiz needs a title');
  const questions = Array.isArray(input.questions) ? input.questions : [];
  if (questions.length > 200) throw new ValidationError('A quiz can have at most 200 questions');
  return {
    title,
    description: str(input.description, 1000),
    leaderboardSize: clampInt(input.leaderboardSize, 1, 50, 5),
    questions: questions.map(normalizeQuestion),
  };
}

function moodQuestion() {
  return normalizeQuestion(
    {
      type: 'mood',
      prompt: 'How are you feeling right now?',
      timeLimit: 30,
      allowComment: true,
    },
    0,
  );
}

module.exports = {
  normalizeQuiz,
  normalizeQuestion,
  moodQuestion,
  ValidationError,
  QUESTION_TYPES,
  DEFAULT_MOOD_OPTIONS,
};
