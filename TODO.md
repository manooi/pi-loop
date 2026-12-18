# TODO

One task per loop iteration. The loop picks the first unchecked box.

- [ ] T1: Scaffold project — `package.json` (type: module, scripts `"test": "node --test"`, `"start": "node src/index.js"`), folders `src/`, `public/`, `test/`, a trivial `test/smoke.test.js` that passes.
- [ ] T2: Storage module `src/store.js` — `load()` / `save(todos)` reading/writing JSON at `process.env.TODO_FILE || ./todos.json`; missing file → `[]`. Tests in `test/store.test.js`.
- [ ] T3: Todo logic `src/todos.js` — `listTodos()`, `addTodo(text)` (trims, rejects empty with `ValidationError`, next id, persists). Tests.
- [ ] T4: `updateTodo(id, patch)` (done/text, validates types) + `removeTodo(id)`; both throw `NotFoundError` for unknown id. Tests.
- [ ] T5: HTTP server `src/server.js` (`createServer()`) + `src/index.js` (listen on `PORT`) — `GET /api/todos`, `POST /api/todos`, JSON body parsing, `400` on invalid JSON/empty text. Tests in `test/api.test.js` using `fetch` on port 0.
- [ ] T6: `PATCH /api/todos/:id` + `DELETE /api/todos/:id`, `404` for unknown id and unknown `/api/*` routes, error JSON shape per SPEC. Tests.
- [ ] T7: Static file serving from `public/` — `/` → `index.html`, content types for html/js/css, path-traversal → `404`. Placeholder `public/index.html`. Tests in `test/static.test.js`.
- [ ] T8: Frontend — `public/index.html`, `public/app.js`, `public/style.css` per SPEC (form, list, toggle, delete, empty state, fetch API, re-render). Test that `/` contains `new-todo-form` and `todo-list` and `/app.js` serves as JavaScript.
- [ ] T9: `README.md` — ADD an "## App" section at the end (keep all existing loop docs untouched): how to run (`npm start`, open http://localhost:3000), API reference with curl examples, how to run tests.
