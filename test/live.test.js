'use strict';
// End-to-end: real HTTP + Socket.IO server, a professor and simulated students.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'quiz-test-'));
process.env.ADMIN_PASSWORD = 'secret-test';
const { server, sessions } = require('../server');
const { io: connect } = require('socket.io-client');

let base;
test.before(() => new Promise((r) => server.listen(0, () => {
  base = `http://localhost:${server.address().port}`;
  r();
})));
test.after(() => {
  for (const s of sessions.values()) s.destroy();
  server.close();
  // socket.io keeps handles alive; the test runner would wait otherwise
  setTimeout(() => process.exit(0), 100).unref();
});

const emit = (sock, ev, payload) => new Promise((r) => sock.emit(ev, payload, r));
const once = (sock, ev, pred = () => true) =>
  new Promise((r) => {
    const fn = (v) => {
      if (pred(v)) {
        sock.off(ev, fn);
        r(v);
      }
    };
    sock.on(ev, fn);
  });

test('a full live quiz with 30 students', async () => {
  // admin login
  let res = await fetch(`${base}/api/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'nope' }) });
  assert.strictEqual(res.status, 401);
  res = await fetch(`${base}/api/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'secret-test' }) });
  const { token } = await res.json();
  const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  assert.strictEqual((await fetch(`${base}/api/quizzes`)).status, 401);

  // upload a media file
  const fd = new FormData();
  fd.append('file', new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' }), 'x.png');
  res = await fetch(`${base}/api/upload`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd });
  const media = await res.json();
  assert.strictEqual(media.kind, 'image');
  assert.strictEqual((await fetch(base + media.url)).status, 200);

  // create a quiz
  res = await fetch(`${base}/api/quizzes`, { method: 'POST', headers: auth, body: JSON.stringify({
    title: 'Live test', leaderboardSize: 5,
    questions: [
      { type: 'mcq', prompt: 'Pick B', media, options: [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }], correct: ['b'], timeLimit: 20 },
      { type: 'open', prompt: 'Say hi', anonymous: true, timeLimit: 20 },
    ],
  }) });
  const quiz = await res.json();
  assert.strictEqual(res.status, 201);

  // host
  const host = connect(base, { auth: { adminToken: token }, transports: ['websocket'] });
  const created = await emit(host, 'host:create', { quizId: quiz.id });
  assert.ok(created.ok, created.error);
  const code = created.code;
  assert.match(code, /^\d{6}$/);

  // students
  const N = 30;
  const students = [];
  for (let i = 0; i < N; i++) {
    const sock = connect(base, { transports: ['websocket'] });
    const r = await emit(sock, 'player:join', { code, name: `Student ${i}` });
    assert.ok(r.ok, r.error);
    students.push({ sock, id: r.playerId });
  }
  const dup = connect(base, { transports: ['websocket'] });
  assert.match((await emit(dup, 'player:join', { code, name: 'student 0' })).error, /taken/);
  assert.match((await emit(dup, 'player:join', { code: '000000', name: 'x' })).error, /No quiz/);
  dup.close();

  // a student socket must not be able to drive the host
  const sneaky = students[0].sock;
  const noAck = await Promise.race([emit(sneaky, 'host:start', {}), new Promise((r) => setTimeout(() => r('ignored'), 300))]);
  assert.strictEqual(noAck, 'ignored');

  // start
  const qStates = students.map((s) => once(s.sock, 'player:state', (v) => v.state === 'question'));
  assert.ok((await emit(host, 'host:start', {})).ok);
  const views = await Promise.all(qStates);
  assert.strictEqual(views[0].question.correct, undefined, 'answer must not leak before reveal');
  const qid = views[0].question.id;

  // everyone answers; odd students are wrong
  const reveal = once(host, 'host:state', (v) => v.state === 'reveal');
  await Promise.all(students.map((s, i) => emit(s.sock, 'player:answer', { questionId: qid, value: i % 2 ? 'a' : 'b' })));
  const hv = await reveal; // auto-reveal because everyone answered
  assert.strictEqual(hv.results.correctCount, N / 2);
  assert.strictEqual(hv.results.fastest.length, 5);
  for (let i = 1; i < hv.results.fastest.length; i++) {
    assert.ok(BigInt(hv.results.fastest[i - 1].elapsedNs) <= BigInt(hv.results.fastest[i].elapsedNs));
  }

  // professor changes leaderboard size live
  const resized = once(host, 'host:state', (v) => v.leaderboardSize === 3);
  await emit(host, 'host:leaderboardSize', { size: 3 });
  assert.strictEqual((await resized).results.fastest.length, 3);

  // reconnecting student keeps score
  const s0 = students[0];
  s0.sock.close();
  const again = connect(base, { transports: ['websocket'] });
  const rejoin = await emit(again, 'player:join', { code, name: 'ignored', playerId: s0.id });
  assert.strictEqual(rejoin.playerId, s0.id);
  s0.sock = again;

  // anonymous open question
  const openStates = students.map((s) => once(s.sock, 'player:state', (v) => v.state === 'question'));
  await emit(host, 'host:next', {});
  const ov = await Promise.all(openStates);
  const r2 = once(host, 'host:state', (v) => v.state === 'reveal');
  await Promise.all(students.map((s, i) => emit(s.sock, 'player:answer', { questionId: ov[0].question.id, value: `hello ${i}` })));
  const hv2 = await r2;
  assert.strictEqual(hv2.results.responses.length, N);
  assert.ok(hv2.results.responses.every((x) => x.name === null));

  // end
  const ended = once(students[1].sock, 'player:state', (v) => v.state === 'ended');
  await emit(host, 'host:next', {});
  const fin = await ended;
  assert.strictEqual(fin.overall.length, 3);
  assert.strictEqual(fin.you.score, 0); // odd student was wrong

  host.close();
  students.forEach((s) => s.sock.close());
});
