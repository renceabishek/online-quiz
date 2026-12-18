'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { GameSession, normalizeText } = require('../src/session');
const { normalizeQuiz, ValidationError } = require('../src/validate');

function makeQuiz(extra = {}) {
  return {
    id: 'q1',
    ...normalizeQuiz({
      title: 'Test',
      leaderboardSize: 2,
      questions: [
        { type: 'mcq', prompt: '2+2?', options: [{ id: 'a', text: '3' }, { id: 'b', text: '4' }], correct: ['b'], timeLimit: 10 },
        { type: 'text', prompt: 'Capital of France?', acceptedAnswers: ['Paris'], timeLimit: 0 },
        { type: 'poll', prompt: 'Favourite?', options: [{ id: 'x', text: 'X' }, { id: 'y', text: 'Y' }], anonymous: true },
        { type: 'open', prompt: 'Thoughts?', anonymous: false },
      ],
      ...extra,
    }),
  };
}

// A fake nanosecond clock we can step precisely.
function fakeClock() {
  let ns = 1_000_000_000n;
  return { hrtime: () => ns, advance: (n) => (ns += BigInt(n)) };
}

test('fastest correct answers are ranked by server time down to the nanosecond', () => {
  const clock = fakeClock();
  const s = new GameSession({ code: '123456', quiz: makeQuiz(), hrtime: clock.hrtime });
  const ids = ['Ann', 'Ben', 'Cat', 'Dan'].map((n) => s.join(n).id);
  s.start();
  const q = s.currentQuestion;
  clock.advance(500); // 500 ns
  s.submitAnswer(ids[2], q.id, 'b'); // Cat correct at 500ns
  clock.advance(1);
  s.submitAnswer(ids[0], q.id, 'b'); // Ann correct at 501ns
  clock.advance(1);
  s.submitAnswer(ids[1], q.id, 'a'); // Ben wrong
  clock.advance(1);
  s.submitAnswer(ids[3], q.id, 'b'); // Dan correct at 503ns
  s.closeQuestion();

  const hv = s.hostView();
  assert.strictEqual(hv.state, 'reveal');
  assert.deepStrictEqual(hv.results.fastest.map((f) => f.name), ['Cat', 'Ann']); // leaderboardSize 2
  assert.strictEqual(hv.results.fastest[0].elapsedNs, '500');
  assert.strictEqual(hv.results.correctCount, 3);

  s.setLeaderboardSize(5);
  assert.deepStrictEqual(s.hostView().results.fastest.map((f) => f.name), ['Cat', 'Ann', 'Dan']);

  const ben = s.playerView(ids[1]);
  assert.strictEqual(ben.reveal.mine.correct, false);
  const dan = s.playerView(ids[3]);
  assert.strictEqual(dan.reveal.mine.fastestRank, 3);
  s.destroy();
});

test('players cannot see the correct answer before reveal, and cannot answer twice', () => {
  const s = new GameSession({ code: '1', quiz: makeQuiz() });
  const p = s.join('Ann');
  s.join('Ben');
  s.start();
  const pv = s.playerView(p.id);
  assert.strictEqual(pv.question.correct, undefined);
  assert.strictEqual(pv.question.acceptedAnswers, undefined);
  s.submitAnswer(p.id, pv.question.id, 'b');
  assert.throws(() => s.submitAnswer(p.id, pv.question.id, 'a'), /already answered/);
  s.destroy();
});

test('text answers ignore case, accents and punctuation', () => {
  assert.strictEqual(normalizeText('  PÁRIS!! '), 'paris');
  const s = new GameSession({ code: '1', quiz: makeQuiz() });
  const p = s.join('Ann');
  s.join('Ben');
  s.start();
  s.closeQuestion();
  s.next();
  s.submitAnswer(p.id, s.currentQuestion.id, 'paris.');
  s.closeQuestion();
  assert.strictEqual(s.playerView(p.id).reveal.mine.correct, true);
  assert.strictEqual(s.players.get(p.id).score, 1000); // no time limit = full points
  s.destroy();
});

test('anonymous questions do not keep who answered what', () => {
  const s = new GameSession({ code: '1', quiz: makeQuiz() });
  const a = s.join('Ann');
  s.join('Ben');
  s.start();
  s.closeQuestion();
  s.next();
  s.closeQuestion();
  s.next(); // anonymous poll
  s.submitAnswer(a.id, s.currentQuestion.id, 'x');
  const stored = s.round.answers.get(a.id);
  assert.strictEqual(stored.anonymous, true);
  s.closeQuestion();
  const hv = s.hostView();
  assert.deepStrictEqual(hv.results.optionCounts.map((c) => c.count), [1, 0]);
  assert.strictEqual(JSON.stringify(hv.results).includes('Ann'), false);
  s.destroy();
});

test('mood check can be inserted at any point and keeps comments anonymous', () => {
  const s = new GameSession({ code: '1', quiz: makeQuiz() });
  const a = s.join('Ann');
  s.join('Ben');
  s.moodCheck(); // from the lobby
  const q = s.currentQuestion;
  assert.strictEqual(q.type, 'mood');
  assert.strictEqual(s.questions.length, 5);
  s.submitAnswer(a.id, q.id, { optionId: q.options[3].id, comment: 'Need coffee' });
  s.closeQuestion();
  const hv = s.hostView();
  assert.deepStrictEqual(hv.results.responses, [{ name: null, text: 'Need coffee' }]);
  assert.strictEqual(s.players.get(a.id).score, 0);
  s.next(); // continues with the first real question
  assert.strictEqual(s.currentQuestion.type, 'mcq');
  s.destroy();
});

test('faster correct answers earn more points', () => {
  const clock = fakeClock();
  const s = new GameSession({ code: '1', quiz: makeQuiz(), hrtime: clock.hrtime });
  const a = s.join('Ann');
  const b = s.join('Ben');
  s.join('Cat');
  s.start();
  const q = s.currentQuestion;
  clock.advance(1e9); // 1s of 10s
  s.submitAnswer(a.id, q.id, 'b');
  clock.advance(7e9); // 8s
  s.submitAnswer(b.id, q.id, 'b');
  assert.strictEqual(s.players.get(a.id).score, 950);
  assert.strictEqual(s.players.get(b.id).score, 600);
  s.destroy();
});

test('duplicate names, kicked players and rejoining', () => {
  const s = new GameSession({ code: '1', quiz: makeQuiz() });
  const a = s.join('Ann');
  assert.throws(() => s.join('ann'), /taken/);
  assert.strictEqual(s.join('whatever', a.id).id, a.id); // rejoin keeps identity
  s.kick(a.id);
  assert.throws(() => s.join('Ann', a.id), /removed/);
  s.destroy();
});

test('quiz validation rejects broken questions', () => {
  assert.throws(() => normalizeQuiz({ title: '', questions: [] }), ValidationError);
  assert.throws(
    () => normalizeQuiz({ title: 't', questions: [{ type: 'mcq', prompt: 'x', options: [{ text: 'a' }, { text: 'b' }] }] }),
    /correct/,
  );
  const q = normalizeQuiz({ title: 't', questions: [{ type: 'mcq', prompt: 'x', media: { kind: 'image', url: 'javascript:alert(1)' },
    options: [{ id: '1', text: 'a' }, { id: '2', text: 'b' }], correct: ['1'] }] });
  assert.strictEqual(q.questions[0].media, null);
});

test('built-in sample quizzes are valid and their media files exist', () => {
  const fs = require('fs');
  const path = require('path');
  const os = require('os');
  const { QuizStore } = require('../src/store');
  const store = new QuizStore(fs.mkdtempSync(path.join(os.tmpdir(), 'quiz-seed-')));
  assert.ok(store.seedSamples(path.join(__dirname, '..', 'samples')) >= 1);
  const quiz = store.get('sample-english-communication');
  assert.ok(quiz, 'English sample quiz is seeded');
  const kinds = new Set();
  for (const q of quiz.questions) {
    if (!q.media) continue;
    assert.ok(q.media, `${q.id} media kept`);
    kinds.add(q.media.kind);
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', q.media.url)), `${q.media.url} exists`);
  }
  assert.deepStrictEqual([...kinds].sort(), ['audio', 'image', 'video']);
  assert.strictEqual(store.seedSamples(path.join(__dirname, '..', 'samples')), 0, 'seeding twice adds nothing');
});
