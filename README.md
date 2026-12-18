# QuizBlast: live online quiz

A real-time classroom quiz for a professor and ~100 students.

- **Professor (admin)** signs in at `/admin`, builds quizzes and launches them live.
- **Students** open the site, enter the 6-digit code (or scan the QR code) and play on their phones.

## Features

- **Question types**
  - ✅ Multiple choice: one or more options can be marked correct
  - ⌨️ Type the answer: checked against accepted answers, ignoring case, accents and punctuation
  - 💬 Open answer: free paragraphs shown on the professor's screen, optionally anonymous
  - 📊 Poll: opinion question, optionally anonymous
  - 💗 Mood check: "How are you feeling?" (Excited / Good / Okay / Bored / Stressed / Lonely) with an optional anonymous "What's on your mind?" comment
- **Media on any question:** upload an image, audio or video file (up to 50 MB), or paste a link.
- **Live flow:** lobby with join code, QR code and player list → professor presses **Start** → each question has a countdown → results appear when time runs out, when everyone has answered, or when the professor stops it.
- **Quick mood check button:** the professor can run an anonymous mood check at any moment (in the lobby or between questions).
- **Fastest-answer leaderboard:** after each question, the top N students who answered *correctly* are ranked by response time. The time is measured on the server with a nanosecond monotonic clock (`process.hrtime.bigint()`), from the moment the question opened until the answer arrived, so students can't fake a faster time from their browser.
- **Leaderboard size is controlled by the professor:** set a default per quiz in the editor and change it live from the host screen (1–50).
- **Scoring:** a correct answer is worth 50–100% of the question's points, more for faster answers. Overall standings, a final podium and a CSV export of every student's score are included.
- **Reliable on phones:** students who lose connection rejoin automatically with their score. The professor can remove a player by clicking their name. Correct answers are never sent to students before the reveal.

## Built-in sample quiz

**Sample: English Grammar & Communication** (`samples/english-grammar-communication.json`) loads automatically on startup. It has 17 questions and uses every feature: an opening mood check; grammar, vocabulary and idiom multiple choice; picture questions; listening questions with audio; video questions; typed answers; an anonymous poll; and an open answer. Its media files are in `public/samples/english/`.

Because it ships with the code, it comes back after a restart even on Render's free plan. If you delete it, it returns on the next restart. If you edit it, your changes last only until the next restart, so use **Copy** first and edit the copy (and export that copy to keep it).

To add more built-in quizzes, put another quiz JSON file with a fixed `"id"` in `samples/`.

## Run locally

```bash
npm install
ADMIN_PASSWORD=choose-a-password npm start
# open http://localhost:3000/admin (professor) and http://localhost:3000 (students)
```

`npm test` runs the unit tests and an end-to-end test with 30 simulated students.

## Deploy on Render

1. Push this repo to GitHub.
2. On https://dashboard.render.com choose **New → Blueprint**, select this repository, and enter an `ADMIN_PASSWORD` when asked.
3. Render builds it and gives you a URL like `https://online-quiz-xxxx.onrender.com`. You can add your own domain under **Settings → Custom Domains**.

**Important notes for the free plan**

- **Storage is temporary.** The free plan wipes the disk on every restart or deploy, so saved quizzes and uploaded files are lost. Use **Export** on the dashboard to keep a JSON backup and **Import** to restore it, or move to a paid instance with a persistent disk (see the comments in `render.yaml`).
- **It sleeps after 15 minutes idle.** The first visit then takes about a minute to wake up, so open the site a few minutes before class.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `ADMIN_PASSWORD` | random (printed in the log) | Professor sign-in password |
| `PORT` | `3000` | HTTP port (Render sets it) |
| `DATA_DIR` | `./data` | Where quizzes (`quizzes.json`) and uploads are stored |
| `MAX_UPLOAD_MB` | `50` | Largest media file allowed |

## How it's built

Node.js + Express + Socket.IO, with no database and no front-end build step.

- `server.js`: HTTP API (auth, quizzes, uploads, QR codes) and the Socket.IO events
- `src/session.js`: the live game engine (players, timing, scoring, leaderboards)
- `src/validate.js`: quiz validation
- `src/store.js`: JSON file storage
- `public/`: the student page (`index.html`), the dashboard (`admin.html`) and the projector screen (`host.html`)

Live sessions are kept in memory on a single server instance, which comfortably handles a class of 100 or more.
