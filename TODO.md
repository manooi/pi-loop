# TODO

One task per loop iteration. The loop picks the first unchecked box.

- [ ] T1: Scaffold + todo logic — `package.json` (type: module, scripts `"test": "node --test"`, `"start": "node src/index.js"`). `src/todos.js`: `listTodos()`, `addTodo(text)` (trims, rejects empty with `ValidationError`, next id, persists), `removeTodo(id)` (throws `NotFoundError` for unknown id); storage is JSON at `process.env.TODO_FILE || ./todos.json`, missing file → `[]`. Tests in `test/todos.test.js`.
- [ ] T2: HTTP API — `src/server.js` (`createServer()`) + `src/index.js` (listen on `PORT`): `GET /api/todos`, `POST /api/todos`, `DELETE /api/todos/:id`, `400` on invalid JSON/empty text, `404` for unknown id and any other route, error JSON shape per SPEC. Tests in `test/api.test.js` using `fetch` on port 0.
- [ ] T3: `README.md` — ADD an "## App" section at the end (keep all existing loop docs untouched): how to run (`npm start`), API reference with curl examples, how to run tests.
