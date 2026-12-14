# LLD practice tracker

A small web app for practising low level design and machine coding rounds. It holds 20 problems in order, walks each one through a five-step loop, keeps the change-request twist sealed until your first version runs, and schedules a from-scratch redo a week after you finish.

What you can do in it:

- Tick off the loop: nouns and verbs, class sketch, first version, twist, review
- Open the twist once step 3 is ticked (the server holds it back until then)
- Read a detailed problem statement for each problem: the interviewer's opening line, the scenario, answers to clarifying questions, and what's out of scope (the short reference requirements stay collapsed until you've written your own)
- Work through a worksheet with one section per step: functional and non-functional requirements, nouns and verbs, class design (notes plus a Mermaid diagram drawn as you type), implementation in a Java editor with several files, what the twist changed, and a review note with a timer
- Think out loud on a full-screen rough sheet per attempt, with tools: Pointer (select, drag to move, Delete to remove, double-click to edit), Text (click anywhere and type), Code (drag a box; editor with line numbers, auto-closing and matching brackets, auto-indent after `{` or `:`, Tab indenting), Pen and Eraser. Zoom from 50% to 200%, save or copy the sheet as a PNG, keep the problem statement in a side panel. Keys: V, T, C, P, E, S, Ctrl/Cmd+Z, Ctrl/Cmd +/-/0, Delete, Esc
- Redo a week later on a fresh blank worksheet; the first attempt stays hidden (enforced by the server) until you finish, then the two show side by side
- Add your own problems from interviews or other sites
- Download a full JSON backup

## Run it on your computer

You need Node.js 20 or newer ([nodejs.org](https://nodejs.org), pick the LTS installer).

```bash
npm install
npm start
```

Open http://localhost:3000 and log in with the password `practice`. Your data is saved in the `data/` folder.

`npm test` runs the API tests.

## Put it online (free)

Two free services: **Neon** stores the data (Postgres), **Render** runs the app. About 15 minutes the first time.

### 1. Push this folder to GitHub

Create an empty **private** repo on GitHub (e.g. `lld-tracker`), then from this folder:

```bash
git remote add origin https://github.com/<you>/lld-tracker.git
git push -u origin main
```

### 2. Create the database on Neon

1. Sign up at [neon.com](https://neon.com) (free, no card).
2. Create a project. Pick the region nearest you (Singapore or Mumbai if offered).
3. On the project dashboard click **Connect** and copy the connection string. It looks like `postgresql://...@...neon.tech/neondb?sslmode=require`.

The app creates its tables and the 20 problems by itself on first start.

### 3. Deploy on Render

1. Sign up at [render.com](https://render.com) with your GitHub account.
2. Click **New > Blueprint**, pick the `lld-tracker` repo. Render reads `render.yaml`.
3. It asks for two values:
   - `APP_PASSWORD`: the password you'll log in with (at least 10 characters).
   - `DATABASE_URL`: the Neon connection string from step 2.
4. Click **Apply**. After a few minutes you get a URL like `https://lld-tracker-xxxx.onrender.com`.

To change something later, push to GitHub and Render redeploys on its own.

### Free plan behaviour to know about

- Render puts the app to sleep after 15 minutes without visits. The first page load after that takes up to a minute. Your data is safe: it lives on Neon, not on Render.
- Neon's free plan gives 1 GB of storage. This app will use a few megabytes in a year.
- Press **Download backup** now and then anyway.

## How it works (short version)

```
browser  --HTTPS-->  Express server (Render)  --SQL-->  Postgres (Neon)
public/app.js         src/app.js   routes                problems
                      src/problems.js rules              progress
                      src/auth.js  login                 attempts (worksheets)
                                                         schema_migrations
```

- **Express** is Node's equivalent of a small Spring MVC: it maps URLs to handler functions.
- **Login**: one password. After logging in, the browser gets a cookie holding an expiry time plus an HMAC signature made with `SESSION_SECRET`. Each request re-checks the signature, so the server needs no session table. Logins last 30 days. Ten wrong passwords from one IP lock it out for 15 minutes.
- **Database**: in production it's Neon's Postgres. Locally and in tests it's PGlite, which is real Postgres compiled to WebAssembly and running inside Node, so the same SQL runs in both places.
- **Migrations** (`src/migrate.js`) run on every start and only apply the ones not yet recorded in `schema_migrations`. To change the schema, add a new migration; never edit an old one.
- **Saving**: the page sends only the fields that changed (`PATCH /api/problems/:id/progress`). Text saves after you pause typing; checkboxes save at once.

### API

All routes except login need the session cookie.

| Method | Path | What it does |
| --- | --- | --- |
| POST | `/api/login` | `{ "password": "..." }`, sets the cookie |
| POST | `/api/logout` | clears the cookie |
| GET | `/api/problems` | all problems with progress |
| GET | `/api/problems/:id` | one problem with its worksheets (`attempts.first`, `attempts.redo`) |
| PATCH | `/api/problems/:id/progress` | `steps` (5 values, 0 or 1) and/or `redone` (true/false) |
| PATCH | `/api/problems/:id/attempts/:n` | worksheet `n` (1 first, 2 redo): any of `functional`, `nonfunctional`, `nouns`, `verbs`, `design`, `diagram`, `code` (`[{name, code}]`), `twistNotes`, `review`, `filesTouched`, `mins`, `addMins`, `roughNotes` (`[{id, x, y, w, text}]`), `roughCode` (`[{id, x, y, w, h, text}]`), `roughSketch` (`[{c, w, p}]`) |
| POST | `/api/problems/:id/redo` | start the redo (after the review step) |
| POST | `/api/problems` | add your own: `title`, `statement` and/or `requirements[]`, `twist`, `hint` |
| DELETE | `/api/problems/:id` | delete one of your own problems |
| GET | `/api/export` | JSON backup |
| GET | `/healthz` | health check for Render |

## Settings

| Variable | Needed | Meaning |
| --- | --- | --- |
| `APP_PASSWORD` | in production | login password, 10+ characters |
| `SESSION_SECRET` | in production | random string for signing cookies (Render generates it) |
| `DATABASE_URL` | in production | Postgres connection string; without it the app uses a local PGlite database |
| `APP_TZ` | no | time zone for "today" and redo dates, default `Asia/Kolkata` |
| `PORT` | no | default 3000 (Render sets it) |
| `PGLITE_DIR` | no | local data folder, default `./data` |
