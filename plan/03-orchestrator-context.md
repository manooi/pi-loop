# Plan: keep the orchestrator's context small

Status: done · 2026-12-18 — extension tested with real pi (deepseek); loop flags tested with fake pi.

## Problem
- The orchestrator is one pi session that grows every loop.
- Pi auto-compacts only at `contextWindow - 16384`. That depends on the provider's listed window: ~256K on openai gpt-6.3-astra (272K), ~1.08M on openrouter (1.1M). A large context costs more and gives worse answers long before that point.
- Each orchestrator call is a new `pi -p --session-id` process that exits right after answering.

## Part 1: extension `pi-compact-pct` (in ../pi-extensions)
- `--compact-pct N`: compact when context is above N% of the window, the same on any provider.
- Checks at `session_start`, awaited before the prompt runs (spike: compacting at the end of a run would be cut off when `-p` exits).
- Off unless the flag is given; pi's own compaction stays on as the safety net.
- Done: unit tests, plus a real-pi run (deepseek, `--compact-pct 2`) wrote a compaction entry and the next answer kept the earlier context.

## Part 2: pi-loop flags
- `--orch-compact-pct N`: the orchestrator's pi gets `-e <ext> --compact-pct N`. Worker and reviewer are unchanged (they are fresh each loop).
- `--compact-ext PATH`: extension file (default `../pi-extensions/extensions/pi-compact-pct/index.ts`). Checked at startup.
- `--orch-max-calls N`: after N orchestrator calls, switch to a fresh session `<id>-r2`, `-r3`, …, which gets ORCHESTRATOR.md again. Backstop that does not depend on pi. Safe because the real state is on disk (TODO.md, git).

## Update: settings instead of flags
- The extension reads `"compactPct": N` from `~/.pi/agent/settings.json` (set to 45). The flag still wins.
- pi-loop no longer loads the extension by default; it comes from the installed package. `--compact-ext` is only for when the package isn't installed, and `--orch-compact-pct` only passes `--compact-pct`.
- pi rejects `--compact-pct` with `Unknown option` when the extension isn't loaded.

## Tests (fake pi)
- The compact flags reach the orchestrator only, never the worker or reviewer.
- With `--orch-max-calls 2`, calls 1–2 use `<id>` and call 3 uses `<id>-r2` with the instructions again.
- A missing extension file gives a clear error at startup.
- No new flags → orchestrator args are unchanged.

## Known limits
- Compaction can only cut at messages; below `keepRecentTokens` (20K) it skips.
- If the pi-extensions package is installed globally *and* loaded with `-e`, the flags would be registered twice; use one or the other.
