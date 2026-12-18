#!/usr/bin/env bash
# ════════════════════════════════════════════════════════════════════
# pi-loop v1 — run the pi agent once per task until TODO.md is done.
#
# Env knobs (set before the command, e.g. `STEP=1 ./loop.sh`):
#   MAX_ITERS=12     hard cap on iterations in this run
#   MAX_RETRIES=2    attempts per task before the loop gives up
#   MODEL=...        pi --model pattern (empty = pi's default model)
#   STEP=1           pause after every iteration (inspect, then Enter)
#   DRY_RUN=1        print the prompt for the next task, don't run pi
# ════════════════════════════════════════════════════════════════════

# -u        : error if we use a variable that was never set (catches typos)
# -o pipefail: a pipeline fails if ANY command in it fails, not just the last
# (no -e on purpose: we want to handle failures ourselves, not exit instantly)
set -uo pipefail

# Move into the folder this script lives in, so relative paths always work
# no matter where you run it from.
cd "$(dirname "$0")"


# ────────────────────────────────────────────────────────────────────
# 1. SETTINGS — read env vars, fall back to defaults
#    Syntax ${VAR:-default} = "use $VAR if set, else default"
# ────────────────────────────────────────────────────────────────────
MAX_ITERS=${MAX_ITERS:-12}        # max loops in one run
MAX_RETRIES=${MAX_RETRIES:-2}     # max attempts on the same task
MODEL=${MODEL:-}                  # empty string = let pi choose
STEP=${STEP:-0}                   # 1 = pause between loops
DRY_RUN=${DRY_RUN:-0}             # 1 = show prompt only

LOG_DIR=logs                      # where per-loop logs go
SUMMARY=$LOG_DIR/summary.tsv      # one row per loop (tab-separated)

# Create the logs folder if missing (-p = no error if it already exists).
mkdir -p "$LOG_DIR"

# If summary.tsv doesn't exist yet, create it with a header row.
# `[ ! -f file ]` = "file does NOT exist".
if [ ! -f "$SUMMARY" ]; then
  printf "iter\ttask\tstatus\tsecs\tfiles\n" > "$SUMMARY"
fi


# ────────────────────────────────────────────────────────────────────
# 2. TERMINAL COLORS — ANSI escape codes for nicer output
# ────────────────────────────────────────────────────────────────────
c_bold=$'\033[1m'   # bold
c_dim=$'\033[2m'    # grey / faint
c_grn=$'\033[32m'   # green
c_red=$'\033[31m'   # red
c_cyn=$'\033[36m'   # cyan
c_off=$'\033[0m'    # reset back to normal


# ────────────────────────────────────────────────────────────────────
# 3. HELPER FUNCTIONS
# ────────────────────────────────────────────────────────────────────

# Print the first unchecked task line from TODO.md, e.g.
#   "- [ ] T3: Todo logic src/todos.js — ..."
# -m1 = stop after first match. Returns non-zero if nothing found
# (that's how the main loop knows everything is done).
next_task_line() {
  grep -m1 -E '^- \[ \] T[0-9]+:' TODO.md
}

# Extract just the task id ("T3") from a task line.
# The regex captures "T<digits>" into \1 and throws away the rest.
task_id() {
  sed -E 's/^- \[ \] (T[0-9]+):.*/\1/' <<<"$1"
}

# Succeeds (exit 0) if task $1 is checked "- [x]" in TODO.md.
# -q = quiet, we only care about the exit code, not the output.
is_checked() {
  grep -qE "^- \[x\] $1:" TODO.md
}

# Flip task $1 back from "- [x]" to "- [ ]" (used when tests fail,
# so the agent's claim of "done" is rejected and the task is retried).
# `sed -i ''` = edit file in place (macOS/BSD sed syntax).
uncheck() {
  sed -i '' -E "s/^- \[x\] $1:/- [ ] $1:/" TODO.md
}

# Run the test suite, writing all output to the file given as $1.
# Before T1 creates package.json there are no tests → count as pass.
run_tests() {
  if [ ! -f package.json ]; then
    return 0                        # nothing to test yet
  fi
  npm test --silent >"$1" 2>&1      # stdout + stderr → log file
}


# ────────────────────────────────────────────────────────────────────
# 4. BASELINE COMMIT — make sure git has a starting point, so every
#    loop afterwards shows up as its own clean diff.
# ────────────────────────────────────────────────────────────────────
# `git rev-parse HEAD` fails if the repo has no commits yet.
if ! git rev-parse HEAD >/dev/null 2>&1; then
  git add -A                                                   # stage everything
  git commit -qm "loop 00: scaffold (spec, todo, prompt, controller)"
fi


# ────────────────────────────────────────────────────────────────────
# 5. COUNTERS
# ────────────────────────────────────────────────────────────────────
# Continue numbering from previous runs: count rows in summary.tsv,
# skipping the header (tail -n +2 = "from line 2 onward").
iter=$(( $(tail -n +2 "$SUMMARY" | wc -l) ))

last_id=""   # task id we worked on in the previous loop
retries=0    # how many times in a row we've retried that same task
runs=0       # loops done in THIS run (compared against MAX_ITERS)


# ────────────────────────────────────────────────────────────────────
# 6. MAIN LOOP — `while :` = loop forever; we exit with `break`
# ────────────────────────────────────────────────────────────────────
while :; do

  # ── 6a. Pick the next task ─────────────────────────────────────
  # If no unchecked task is left, next_task_line fails → we're done.
  if ! line=$(next_task_line); then
    echo "${c_grn}${c_bold}✔ All tasks done.${c_off}"
    break
  fi

  id=$(task_id "$line")    # e.g. "T3"
  desc=${line#*: }         # strip everything up to the first ": " → description

  # ── 6b. Stop conditions ────────────────────────────────────────
  # Same task as last loop? That means last attempt failed → count a retry.
  # New task? Reset the retry counter.
  if [ "$id" = "$last_id" ]; then
    retries=$((retries + 1))
  else
    retries=0
    last_id=$id
  fi

  # Too many failed attempts on one task → stop, a human should look.
  if [ "$retries" -ge "$MAX_RETRIES" ]; then
    echo "${c_red}${c_bold}✘ $id failed $MAX_RETRIES times — stopping. See PROGRESS.md and $LOG_DIR/.${c_off}"
    break
  fi

  # Hit the iteration cap for this run → stop (protects cost / runaway).
  if [ "$runs" -ge "$MAX_ITERS" ]; then
    echo "${c_red}${c_bold}✘ MAX_ITERS=$MAX_ITERS reached — stopping.${c_off}"
    break
  fi

  # ── 6c. Prepare this iteration ─────────────────────────────────
  iter=$((iter + 1))                 # global loop number (across runs)
  runs=$((runs + 1))                 # loops in this run
  n=$(printf "%02d" "$iter")         # zero-padded: 1 → "01"
  log=$LOG_DIR/iter-$n.log           # agent output for this loop

  # Build the prompt: fixed instructions from PROMPT.md + the one task.
  prompt="$(cat PROMPT.md)

## Assigned task
$id: $desc"

  # Print a banner so each loop is easy to spot in the terminal.
  echo
  echo "${c_cyn}${c_bold}━━━━━━━━━━ LOOP $n ━━ $id ━━ attempt $((retries + 1))/$MAX_RETRIES ━━━━━━━━━━${c_off}"
  echo "${c_dim}$desc${c_off}"
  echo "${c_dim}log: $log${c_off}"

  # Dry run: show what WOULD be sent to pi, then quit without running it.
  if [ "$DRY_RUN" = 1 ]; then
    echo "----- prompt -----"
    echo "$prompt"
    echo "------------------"
    break
  fi

  # ── 6d. Run the agent ──────────────────────────────────────────
  start=$(date +%s)                  # start time in seconds

  # Only pass --model if MODEL was set. Stored in an array so a value
  # with spaces stays one argument.
  model_args=()
  if [ -n "$MODEL" ]; then
    model_args=(--model "$MODEL")
  fi

  # pi flags:
  #   -p           non-interactive: run the prompt, then exit
  #   --no-session fresh context every loop, nothing saved between loops
  # ${arr[@]+"${arr[@]}"} = expand the array only if it has items
  #   (needed because empty arrays + `set -u` error on macOS bash 3.2).
  # 2>&1 | tee  = show output live AND save it to the log file.
  pi -p --no-session ${model_args[@]+"${model_args[@]}"} "$prompt" 2>&1 | tee "$log"

  # PIPESTATUS[0] = exit code of the FIRST command in the pipe (pi),
  # not of tee (which almost always succeeds).
  pi_rc=${PIPESTATUS[0]}

  secs=$(( $(date +%s) - start ))    # how long the agent took

  # ── 6e. Verify — never trust the agent's word ──────────────────
  # Checks run in order; the first failure wins.
  status=PASS
  reason=""
  if [ "$pi_rc" -ne 0 ]; then
    # pi itself crashed / errored.
    status=FAIL
    reason="pi exit $pi_rc"
  elif ! is_checked "$id"; then
    # Agent didn't tick the box → it didn't claim the task was done.
    status=FAIL
    reason="task not checked off"
  elif ! run_tests "$LOG_DIR/iter-$n.test.log"; then
    # Agent claimed done, but tests are red → reject and untick.
    status=FAIL
    reason="npm test failed"
    uncheck "$id"
  fi

  # ── 6f. Checkpoint in git ──────────────────────────────────────
  git add -A                                                     # stage all changes
  files=$(git diff --cached --name-only | wc -l | tr -d ' ')     # count changed files
  # ${reason:+ ($reason)} = add " (reason)" only if reason is non-empty.
  # --allow-empty = commit even if the agent changed nothing (keeps one
  #                 commit per loop, so the history stays 1:1 with loops).
  git commit -qm "loop $n: $id $status${reason:+ ($reason)}" --allow-empty

  # Append one row to the summary table.
  printf "%s\t%s\t%s\t%s\t%s\n" "$n" "$id" "$status" "$secs" "$files" >> "$SUMMARY"

  # ── 6g. Report this loop ───────────────────────────────────────
  echo
  if [ "$status" = PASS ]; then
    echo "${c_grn}${c_bold}✔ LOOP $n $id PASS${c_off}  ${secs}s, $files files"
  else
    echo "${c_red}${c_bold}✘ LOOP $n $id FAIL${c_off}  ($reason) ${secs}s"
  fi

  # Show the commit we just made + which files it touched (indented).
  git --no-pager show --stat --format="  %h %s" HEAD | sed 's/^/  /'

  # Step mode: wait for Enter before the next loop (Ctrl-C to quit).
  if [ "$STEP" = 1 ]; then
    read -rp "${c_dim}[Enter] next loop, Ctrl-C stop${c_off} " _
  fi

done


# ────────────────────────────────────────────────────────────────────
# 7. FINAL SUMMARY — print summary.tsv as an aligned table
# ────────────────────────────────────────────────────────────────────
echo
echo "${c_bold}Summary${c_off}"
column -t -s $'\t' "$SUMMARY"   # -t = table, -s TAB = column separator
