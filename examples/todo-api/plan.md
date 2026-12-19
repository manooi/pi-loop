# Todo API

Build a small todo JSON API: Node.js (v24, ES modules). No frontend.

## Rules
- Zero dependencies. Use only Node built-ins (`node:http`, `node:fs`, `node:path`, ...). No frameworks, no build step.
- Tests use the built-in runner: `node --test` (files in `test/*.test.js`). Use global `fetch` against a server started on port `0` (random free port) — never a fixed port in tests.
- Data stored in `todos.json` in the working directory (path overridable via `TODO_FILE` env var, so tests use a temp file).
- Code in `src/`. Start with `npm start` → `node src/index.js`, port from `PORT` env (default `3000`).
- `src/server.js` exports `createServer()` returning an `http.Server` (not listening), so tests can start/stop it.

## Todo shape
```json
{ "id": 1, "text": "buy milk", "createdAt": "2026-12-18T10:00:00.000Z" }
```
- `id` = auto-increment integer (max existing id + 1).

## API (JSON in/out, `Content-Type: application/json`)
| Method | Path | Body | Success | Errors |
|---|---|---|---|---|
| GET | `/api/todos` | – | `200` array of todos | – |
| POST | `/api/todos` | `{ "text": "..." }` | `201` created todo | `400` empty/missing text or invalid JSON |
| DELETE | `/api/todos/:id` | – | `204` no body | `404` unknown id |

- Error body: `{ "error": "<message>" }`, e.g. `{ "error": "Todo #5 not found" }`.
- Any other route → `404` JSON error.

## Done when
All tasks below are checked and `npm test` passes.

## Tasks

- [ ] T1: Scaffold + todo logic — `package.json` (type: module, scripts `"test": "node --test"`, `"start": "node src/index.js"`). `src/todos.js`: `listTodos()`, `addTodo(text)` (trims, rejects empty with `ValidationError`, next id, persists), `removeTodo(id)` (throws `NotFoundError` for unknown id); storage is JSON at `process.env.TODO_FILE || ./todos.json`, missing file → `[]`. Tests in `test/todos.test.js`.
- [ ] T2: HTTP API — `src/server.js` (`createServer()`) + `src/index.js` (listen on `PORT`): `GET /api/todos`, `POST /api/todos`, `DELETE /api/todos/:id`, `400` on invalid JSON/empty text, `404` for unknown id and any other route, error JSON shape as above. Tests in `test/api.test.js` using `fetch` on port 0.
- [ ] T3: `README.md` — how to run (`npm start`), API reference with curl examples, how to run tests.
