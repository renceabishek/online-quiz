'use strict';

const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const QRCode = require('qrcode');
const { Server } = require('socket.io');

const { QuizStore } = require('./src/store');
const { ValidationError } = require('./src/validate');
const { GameSession, GameError } = require('./src/session');

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const MAX_UPLOAD_MB = Number(process.env.MAX_UPLOAD_MB) || 50;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // live sessions idle this long are dropped

let ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
if (!ADMIN_PASSWORD) {
  ADMIN_PASSWORD = crypto.randomBytes(6).toString('hex');
  console.warn(`\n[!] ADMIN_PASSWORD is not set. Using a temporary password: ${ADMIN_PASSWORD}\n`);
}

fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const store = new QuizStore(DATA_DIR);
store.seedSamples(path.join(__dirname, 'samples'));

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1e5, pingInterval: 10000, pingTimeout: 8000 });

// ---------------- admin auth ----------------

// Tokens live in memory: a restart signs the professor out, which is fine.
const adminTokens = new Map(); // token -> expiry
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

function issueToken() {
  const token = crypto.randomBytes(24).toString('hex');
  adminTokens.set(token, Date.now() + TOKEN_TTL_MS);
  return token;
}

function validToken(token) {
  if (!token || typeof token !== 'string') return false;
  const exp = adminTokens.get(token);
  if (!exp) return false;
  if (exp < Date.now()) {
    adminTokens.delete(token);
    return false;
  }
  return true;
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

const loginAttempts = new Map(); // ip -> { count, resetAt }
function tooManyAttempts(ip) {
  const now = Date.now();
  const rec = loginAttempts.get(ip) || { count: 0, resetAt: now + 15 * 60 * 1000 };
  if (rec.resetAt < now) {
    rec.count = 0;
    rec.resetAt = now + 15 * 60 * 1000;
  }
  rec.count += 1;
  loginAttempts.set(ip, rec);
  return rec.count > 20;
}

function requireAdmin(req, res, next) {
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!validToken(token)) return res.status(401).json({ error: 'Please sign in again' });
  next();
}

// ---------------- HTTP routes ----------------

app.use(express.json({ limit: '2mb' }));
app.use(
  express.static(path.join(__dirname, 'public'), {
    extensions: ['html'],
    setHeaders: (res, file) => {
      if (file.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
    },
  }),
);
app.use(
  '/uploads',
  express.static(UPLOAD_DIR, {
    maxAge: '7d',
    setHeaders: (res) => res.setHeader('X-Content-Type-Options', 'nosniff'),
  }),
);

app.get('/healthz', (req, res) => res.json({ ok: true }));

app.post('/api/admin/login', (req, res) => {
  if (tooManyAttempts(req.ip)) return res.status(429).json({ error: 'Too many attempts, try again later' });
  const { password } = req.body || {};
  if (!password || !safeEqual(password, ADMIN_PASSWORD)) {
    return res.status(401).json({ error: 'Wrong password' });
  }
  loginAttempts.delete(req.ip);
  res.json({ token: issueToken() });
});

app.post('/api/admin/logout', requireAdmin, (req, res) => {
  adminTokens.delete(req.get('authorization').slice(7));
  res.json({ ok: true });
});

app.get('/api/quizzes', requireAdmin, (req, res) => res.json(store.list()));

app.get('/api/quizzes/:id', requireAdmin, (req, res) => {
  const quiz = store.get(req.params.id);
  if (!quiz) return res.status(404).json({ error: 'Quiz not found' });
  res.json(quiz);
});

function handleValidation(res, fn) {
  try {
    return fn();
  } catch (err) {
    if (err instanceof ValidationError) return res.status(400).json({ error: err.message });
    throw err;
  }
}

app.post('/api/quizzes', requireAdmin, (req, res) =>
  handleValidation(res, () => res.status(201).json(store.create(req.body))),
);

app.put('/api/quizzes/:id', requireAdmin, (req, res) =>
  handleValidation(res, () => {
    const quiz = store.update(req.params.id, req.body);
    if (!quiz) return res.status(404).json({ error: 'Quiz not found' });
    res.json(quiz);
  }),
);

app.delete('/api/quizzes/:id', requireAdmin, (req, res) => {
  if (!store.remove(req.params.id)) return res.status(404).json({ error: 'Quiz not found' });
  res.json({ ok: true });
});

const ALLOWED_MEDIA = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/ogg': '.ogg',
  'audio/webm': '.weba',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/aac': '.aac',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/ogg': '.ogv',
  'video/quicktime': '.mov',
};

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (req, file, cb) => cb(null, crypto.randomUUID() + ALLOWED_MEDIA[file.mimetype]),
  }),
  limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    if (ALLOWED_MEDIA[file.mimetype]) cb(null, true);
    else cb(new ValidationError('Only images, audio and video files can be uploaded'));
  },
});

app.post('/api/upload', requireAdmin, (req, res) => {
  upload.single('file')(req, res, (err) => {
    if (err) {
      const msg =
        err.code === 'LIMIT_FILE_SIZE' ? `File is larger than ${MAX_UPLOAD_MB} MB` : err.message || 'Upload failed';
      return res.status(400).json({ error: msg });
    }
    if (!req.file) return res.status(400).json({ error: 'No file received' });
    const kind = req.file.mimetype.split('/')[0];
    res.json({ url: `/uploads/${req.file.filename}`, kind });
  });
});

app.get('/api/qr', async (req, res) => {
  const text = String(req.query.text || '').slice(0, 500);
  if (!text) return res.status(400).end();
  const svg = await QRCode.toString(text, { type: 'svg', margin: 1, color: { dark: '#1b1446', light: '#ffffff' } });
  res.type('image/svg+xml').send(svg);
});

app.get('/api/sessions/:code', (req, res) => {
  const s = sessions.get(String(req.params.code));
  if (!s) return res.status(404).json({ error: 'No quiz is running with that code' });
  res.json({ code: s.code, title: s.title, state: s.state });
});

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Something went wrong' });
});

// ---------------- live sessions ----------------

const sessions = new Map(); // code -> GameSession
const playerSockets = new Map(); // `${code}:${playerId}` -> Set<socketId>

function newCode() {
  for (let i = 0; i < 1000; i++) {
    const code = String(crypto.randomInt(100000, 1000000));
    if (!sessions.has(code)) return code;
  }
  throw new Error('No free session codes');
}

const hostRoom = (code) => `host:${code}`;

function pushHost(session) {
  io.to(hostRoom(session.code)).emit('host:state', session.hostView());
}

function pushPlayers(session) {
  for (const playerId of session.players.keys()) pushPlayer(session, playerId);
}

function pushPlayer(session, playerId) {
  const ids = playerSockets.get(`${session.code}:${playerId}`);
  if (!ids || ids.size === 0) return;
  const view = session.playerView(playerId);
  for (const id of ids) io.to(id).emit('player:state', view);
}

// Batch rapid updates (e.g. 100 answers in one second) into one host push.
const pendingHostPush = new Set();
function scheduleHostPush(session) {
  if (pendingHostPush.has(session.code)) return;
  pendingHostPush.add(session.code);
  setTimeout(() => {
    pendingHostPush.delete(session.code);
    if (sessions.get(session.code) === session) pushHost(session);
  }, 150);
}

let playerCountTimer = new Map();
function schedulePlayerCountPush(session) {
  if (playerCountTimer.has(session.code)) return;
  playerCountTimer.set(
    session.code,
    setTimeout(() => {
      playerCountTimer.delete(session.code);
      if (sessions.get(session.code) !== session) return;
      io.to(`play:${session.code}`).emit('player:count', session.players.size);
    }, 500),
  );
}

function createSession(quiz) {
  const code = newCode();
  const session = new GameSession({
    code,
    quiz,
    onChange: (what) => {
      if (what === 'phase') {
        pushHost(session);
        pushPlayers(session);
      } else if (what === 'players') {
        scheduleHostPush(session);
        schedulePlayerCountPush(session);
      } else {
        scheduleHostPush(session);
      }
    },
  });
  sessions.set(code, session);
  return session;
}

setInterval(() => {
  const cutoff = Date.now() - SESSION_TTL_MS;
  for (const [code, s] of sessions) {
    if (s.lastActivity < cutoff) {
      s.destroy();
      sessions.delete(code);
    }
  }
}, 10 * 60 * 1000).unref();

function ack(cb, fn) {
  const reply = typeof cb === 'function' ? cb : () => {};
  try {
    reply({ ok: true, ...(fn() || {}) });
  } catch (err) {
    if (err instanceof GameError) reply({ ok: false, error: err.message });
    else {
      console.error(err);
      reply({ ok: false, error: 'Something went wrong' });
    }
  }
}

io.on('connection', (socket) => {
  const adminToken = socket.handshake.auth && socket.handshake.auth.adminToken;
  const isHost = validToken(adminToken);
  if (adminToken && !isHost) socket.emit('auth:invalid');

  // ----- host (professor) events -----
  if (isHost) {
    const hostSession = () => {
      const s = sessions.get(socket.data.code);
      if (!s) throw new GameError('This live session no longer exists');
      return s;
    };

    socket.on('host:create', ({ quizId } = {}, cb) =>
      ack(cb, () => {
        const quiz = store.get(quizId);
        if (!quiz) throw new GameError('Quiz not found');
        const s = createSession(quiz);
        socket.data.code = s.code;
        socket.join(hostRoom(s.code));
        socket.emit('host:state', s.hostView());
        return { code: s.code };
      }),
    );

    socket.on('host:attach', ({ code } = {}, cb) =>
      ack(cb, () => {
        const s = sessions.get(String(code));
        if (!s) throw new GameError('This live session no longer exists');
        if (socket.data.code) socket.leave(hostRoom(socket.data.code));
        socket.data.code = s.code;
        socket.join(hostRoom(s.code));
        socket.emit('host:state', s.hostView());
        return { code: s.code };
      }),
    );

    socket.on('host:sessions', (_, cb) =>
      ack(cb, () => ({
        sessions: [...sessions.values()]
          .filter((s) => s.state !== 'ended')
          .map((s) => ({ code: s.code, title: s.title, state: s.state, players: s.players.size })),
      })),
    );

    const action = (name, fn) =>
      socket.on(name, (payload = {}, cb) => ack(cb, () => fn(hostSession(), payload)));

    action('host:start', (s) => s.start());
    action('host:next', (s) => s.next());
    action('host:close', (s) => s.closeQuestion());
    action('host:mood', (s) => s.moodCheck());
    action('host:end', (s) => s.end());
    action('host:leaderboardSize', (s, { size }) => s.setLeaderboardSize(size));
    action('host:kick', (s, { playerId }) => {
      const room = `${s.code}:${playerId}`;
      for (const id of playerSockets.get(room) || []) {
        io.to(id).emit('player:kicked');
        const sock = io.sockets.sockets.get(id);
        if (sock) sock.leave(`play:${s.code}`);
      }
      playerSockets.delete(room);
      s.kick(playerId);
    });
  }

  // ----- player (student) events -----
  socket.on('player:join', ({ code, name, playerId } = {}, cb) =>
    ack(cb, () => {
      const s = sessions.get(String(code || '').trim());
      if (!s) throw new GameError('No quiz is running with that code');
      const player = s.join(name, playerId);
      if (socket.data.player) leavePlayer(socket);
      socket.data.player = { code: s.code, playerId: player.id };
      const key = `${s.code}:${player.id}`;
      if (!playerSockets.has(key)) playerSockets.set(key, new Set());
      playerSockets.get(key).add(socket.id);
      socket.join(`play:${s.code}`);
      s.setConnected(player.id, true);
      socket.emit('player:state', s.playerView(player.id));
      return { playerId: player.id, code: s.code };
    }),
  );

  socket.on('player:answer', ({ questionId, value } = {}, cb) =>
    ack(cb, () => {
      const p = socket.data.player;
      const s = p && sessions.get(p.code);
      if (!s) throw new GameError('You are not in a quiz');
      const result = s.submitAnswer(p.playerId, questionId, value);
      return result;
    }),
  );

  socket.on('time:sync', (_, cb) => typeof cb === 'function' && cb(Date.now()));

  socket.on('disconnect', () => leavePlayer(socket));
});

function leavePlayer(socket) {
  const p = socket.data.player;
  if (!p) return;
  socket.data.player = null;
  const key = `${p.code}:${p.playerId}`;
  const ids = playerSockets.get(key);
  if (ids) {
    ids.delete(socket.id);
    if (ids.size === 0) {
      playerSockets.delete(key);
      const s = sessions.get(p.code);
      if (s) s.setConnected(p.playerId, false);
    }
  }
}

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`Online quiz running on http://localhost:${PORT}`);
    console.log(`Professor dashboard: http://localhost:${PORT}/admin`);
  });
}

module.exports = { app, server, io, sessions, store, issueToken };
