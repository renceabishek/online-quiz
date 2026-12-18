'use strict';
// Quiz storage: a single JSON file in DATA_DIR. Writes go to a temp file
// and are renamed into place so a crash mid-write never corrupts the file.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { normalizeQuiz } = require('./validate');

class QuizStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.file = path.join(dataDir, 'quizzes.json');
    fs.mkdirSync(dataDir, { recursive: true });
    this.quizzes = new Map();
    if (fs.existsSync(this.file)) {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      for (const q of raw) this.quizzes.set(q.id, q);
    }
  }

  /**
   * Adds the built-in sample quizzes (samples/*.json) that aren't stored yet.
   * They ship with the code, so they come back even after the free Render
   * plan wipes the disk on a restart.
   */
  seedSamples(samplesDir) {
    if (!fs.existsSync(samplesDir)) return 0;
    let added = 0;
    for (const file of fs.readdirSync(samplesDir).filter((f) => f.endsWith('.json')).sort()) {
      const raw = JSON.parse(fs.readFileSync(path.join(samplesDir, file), 'utf8'));
      if (!raw.id || this.quizzes.has(raw.id)) continue;
      const now = new Date().toISOString();
      this.quizzes.set(raw.id, { ...normalizeQuiz(raw), id: raw.id, createdAt: now, updatedAt: now });
      added += 1;
    }
    if (added) this.persist();
    return added;
  }

  persist() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify([...this.quizzes.values()], null, 2));
    fs.renameSync(tmp, this.file);
  }

  list() {
    return [...this.quizzes.values()]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((q) => ({
        id: q.id,
        title: q.title,
        description: q.description,
        questionCount: q.questions.length,
        updatedAt: q.updatedAt,
      }));
  }

  get(id) {
    return this.quizzes.get(id) || null;
  }

  create(input) {
    const now = new Date().toISOString();
    const quiz = { ...normalizeQuiz(input), id: crypto.randomUUID(), createdAt: now, updatedAt: now };
    this.quizzes.set(quiz.id, quiz);
    this.persist();
    return quiz;
  }

  update(id, input) {
    const existing = this.quizzes.get(id);
    if (!existing) return null;
    const quiz = {
      ...normalizeQuiz(input),
      id,
      createdAt: existing.createdAt,
      updatedAt: new Date().toISOString(),
    };
    this.quizzes.set(id, quiz);
    this.persist();
    return quiz;
  }

  remove(id) {
    const ok = this.quizzes.delete(id);
    if (ok) this.persist();
    return ok;
  }
}

module.exports = { QuizStore };
