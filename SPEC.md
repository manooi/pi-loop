# SPEC — Todo Web App

Build a small todo web app: Node.js (v24, ES modules) JSON API + plain HTML/CSS/JS frontend.

## Rules
- Zero dependencies. Use only Node built-ins (`node:http`, `node:fs`, `node:path`, ...). No frameworks, no bundler, no build step.
- Tests use the built-in runner: `node --test` (files in `test/*.test.js`). Use global `fetch` against a server started on port `0` (random free port) — never a fixed port in tests.
- Data stored in `todos.json` in the working directory (path overridable via `TODO_FILE` env var, so tests use a temp file).
- Backend code in `src/`. Frontend in `public/`. Start with `npm start` → `node src/index.js`, port from `PORT` env (default `3000`).
- `src/server.js` exports `createServer()` returning an `http.Server` (not listening), so tests can start/stop it.

## Todo shape
```json
{ "id": 1, "text": "buy milk", "done": false, "createdAt": "2026-12-18T10:00:00.000Z" }
```
- `id` = auto-increment integer (max existing id + 1).

## API (JSON in/out, `Content-Type: application/json`)
| Method | Path | Body | Success | Errors |
|---|---|---|---|---|
| GET | `/api/todos` | – | `200` array of todos | – |
| POST | `/api/todos` | `{ "text": "..." }` | `201` created todo | `400` empty/missing text or invalid JSON |
| PATCH | `/api/todos/:id` | `{ "done"?: bool, "text"?: string }` | `200` updated todo | `400` invalid body, `404` unknown id |
| DELETE | `/api/todos/:id` | – | `204` no body | `404` unknown id |

- Error body: `{ "error": "<message>" }`, e.g. `{ "error": "Todo #5 not found" }`.
- Unknown `/api/*` route → `404` JSON error.

## Frontend
- `GET /` serves `public/index.html`; other files in `public/` served with correct `Content-Type` (html, js, css). Requests escaping `public/` (path traversal) → `404`.
- Page: title "Todos", a form (`id="new-todo-form"`) with text input + Add button, and a list (`id="todo-list"`).
- Each item: checkbox to toggle done (done items struck through), text, delete button.
- Shows "No todos yet." when empty. All actions call the API and re-render without page reload.

## Done when
All tasks in TODO.md checked and `npm test` passes.
