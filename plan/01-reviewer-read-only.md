# Plan: make the reviewer read-only without `--plan`

Status: done · 2026-12-18 — real-pi test (Testing step 3) still pending: blocked by model usage limit; pi accepted the flags.

## Problem
- `controller/review.mjs` runs the reviewer with `--plan`.
- `--plan` comes from a pi extension, not pi itself. Where that extension is missing, it may fail or do nothing.

## Fix
1. In `controller/config.mjs`, add one constant for the read-only flags:
   `READ_ONLY_PI_ARGS = ['--tools', 'read,grep,find,ls', '--no-mcp']`
   - `--tools` = only these tools: no bash, edit or write.
   - `--no-mcp` = also drop MCP tools (`--tools` keeps them otherwise).
2. In `controller/review.mjs`, replace `'--plan'` with `...READ_ONLY_PI_ARGS`.
   - The future orchestrator will use the same constant.
3. Keep `undoReviewerEdits()` as a backstop, in case an extension adds a tool that can write.
4. In `REVIEW.md`, change "read-only mode" to "you only have read/search tools".
5. In `README.md`, change "read-only `--plan` mode" to the new flags.

## Testing
1. Fake `pi`: check that the reviewer call now gets `--tools read,grep,find,ls --no-mcp`, and that `--plan` is gone.
2. Fake `pi`: rerun the approve / changes / no-verdict / reviewer-edits cases. All should still pass.
3. Real `pi`, once, in a throwaway copy of the repo (one small model call):
   `pi -p --no-session --tools read,grep,find,ls --no-mcp "create file x.txt"`
   Expect: no `x.txt`, and the model says it can't write.
4. Dry run of the loop still works.

## Not in this change
- The orchestrator (next step, its own plan).
- The coder's tools: it still gets pi's defaults.

## After
- Commit: "Make reviewer read-only via --tools instead of --plan".
