#!/usr/bin/env bash
# Ojihan local harness mode (OpenCode + ComfyUI), opt-in.
# This is a separate way to run the game; normal play is unchanged.
# See docs/opencode-comfyui.md.
#
#   ./run-opencode-comfyui.sh                 start everything and attach to the game master TUI
#   ./run-opencode-comfyui.sh --no-attach     start everything, print how to attach later
#   ./run-opencode-comfyui.sh --no-browser    do not open Firefox
#   ./run-opencode-comfyui.sh --stop          stop servers, ComfyUI bridge, monitors, and session
#
# Env:
#   OJIHAN_WEB_PORT=8794     static server port (game URL)
#   OJIHAN_COMFY_URL=http://127.0.0.1:8188
#   OJIHAN_SESSION_ID=ses_ojihan_game
#   OJIHAN_MODEL=...         provider/model for the game master (default: your OpenCode default)
#   OJIHAN_BROWSER=firefox   browser command
#   OJIHAN_RUN_DIR=.ojihan-run
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

DBG_PORT=8783
WEB_PORT="${OJIHAN_WEB_PORT:-8794}"
GAME_URL="http://127.0.0.1:${WEB_PORT}/"
GAME_MODE_URL="${GAME_URL}?mode=comfy"
COMFY_URL="${OJIHAN_COMFY_URL:-http://127.0.0.1:8188}"
SESSION_ID="${OJIHAN_SESSION_ID:-ses_ojihan_game}"
SESSION_TITLE="${OJIHAN_SESSION_TITLE:-Ojihan game master}"
AGENT_ID="${OJIHAN_AGENT:-ojihan}"
RUN_DIR="${OJIHAN_RUN_DIR:-$ROOT/.ojihan-run}"
MONITORS_FILE="${OPENCODE_MONITORS_STATE_FILE:-$HOME/.local/state/opencode-monitors/monitors.json}"

MODE=supervise
OPEN_BROWSER=1

for arg in "$@"; do
  case "$arg" in
    --no-attach|--detach) MODE=detach ;;
    --attach) MODE=attach ;;
    --no-browser) OPEN_BROWSER=0 ;;
    --browser) OPEN_BROWSER=1 ;;
    -h|--help) sed -n '2,17p' "$0"; exit 0 ;;
    --stop) STOP=1 ;;
    *) echo "Unknown option: $arg (try --help)" >&2; exit 2 ;;
  esac
done

say() { printf '\n\033[1;35m[ojihan]\033[0m %s\n' "$*"; }
warn() { printf '\n\033[1;33m[ojihan]\033[0m %s\n' "$*" >&2; }
die() { warn "$*"; exit 1; }

mkdir -p "$RUN_DIR"

STOPPED=0
SUPERVISOR_PID=0
stop_game() {
  [ "$STOPPED" = 1 ] && return 0
  STOPPED=1
  if [ "${SUPERVISOR_PID:-0}" != 0 ]; then
    kill "$SUPERVISOR_PID" 2>/dev/null || true
  fi
  say "Shutting down Ojihan…"

  # Stop this session's persistent monitors by their recorded process IDs.
  if command -v node >/dev/null 2>&1 && [ -f "$MONITORS_FILE" ]; then
    node -e '
      let fs = require("fs");
      let [file, sid] = process.argv.slice(1);
      let list;
      try { list = JSON.parse(fs.readFileSync(file, "utf8")); } catch { process.exit(0); }
      for (let m of list) if (m.sessionID === sid && m.status === "running" && m.pid) console.log(m.pid);
    ' "$MONITORS_FILE" "$SESSION_ID" 2>/dev/null | while IFS= read -r pid; do
      [ -n "$pid" ] || continue
      if ps -p "$pid" -o args= 2>/dev/null | grep -q 'bin/watch-'; then
        kill "$pid" 2>/dev/null || true
      fi
    done
  fi
  sleep 0.3

  # Close the OpenCode game session too; game continuity lives in meta/notes.yaml.
  if command -v opencode >/dev/null 2>&1; then
    opencode api delete "/api/session/${SESSION_ID}" >/dev/null 2>&1 || true
  fi

  # Stop the bridge and the two game servers.
  for name in comfy dbgserver serve; do
    if [ -f "$RUN_DIR/$name.pid" ]; then
      kill "$(cat "$RUN_DIR/$name.pid")" 2>/dev/null || true
    fi
  done
  sleep 0.3
  for port in "$DBG_PORT" "$WEB_PORT"; do
    if command -v fuser >/dev/null 2>&1; then
      fuser -k "${port}/tcp" 2>/dev/null || true
    fi
  done
  rm -f "$RUN_DIR/dbgserver.pid" "$RUN_DIR/serve.pid" "$RUN_DIR/comfy.pid" "$RUN_DIR/mode"
  stty sane 2>/dev/null || true
  say "Ojihan closed. (ComfyUI itself was left running.)"
}

if [ "${STOP:-0}" = 1 ]; then
  stop_game
  exit 0
fi

# Ctrl+C during startup should also clean up partial state.
if [ "$MODE" != detach ]; then
  trap 'stop_game; exit 130' INT
  trap 'stop_game; exit 143' TERM
  trap 'stop_game; exit 129' HUP
fi

for cmd in node npm curl opencode; do
  command -v "$cmd" >/dev/null 2>&1 || die "Missing required command: $cmd"
done

# ---- dependencies ---------------------------------------------------------
if [ ! -d node_modules/ws ]; then
  say "Installing Node dependencies…"
  if [ -f package-lock.json ]; then
    npm ci --no-audit --no-fund
  else
    npm install --no-audit --no-fund
  fi
fi

# ---- dbgserver ------------------------------------------------------------
if curl -fsS "http://127.0.0.1:${DBG_PORT}/health" >/dev/null 2>&1; then
  running_dbg_dir=$(curl -fsS "http://127.0.0.1:${DBG_PORT}/meta" 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{let j=JSON.parse(s);process.stdout.write(String(j.dbgDir||""))}catch{}})' 2>/dev/null || true)
  if [ -n "$running_dbg_dir" ] && [ "$running_dbg_dir" != "$ROOT/.ojihan-dbg" ]; then
    die "dbgserver on ${DBG_PORT} belongs to ${running_dbg_dir}, not ${ROOT}/.ojihan-dbg. Stop it first."
  fi
  say "dbgserver already running on ${DBG_PORT}."
else
  say "Starting dbgserver on ${DBG_PORT}…"
  node bin/dbgserver.mjs --port "$DBG_PORT" >"$RUN_DIR/dbgserver.log" 2>&1 &
  echo $! >"$RUN_DIR/dbgserver.pid"
  for _ in $(seq 1 75); do
    curl -fsS "http://127.0.0.1:${DBG_PORT}/health" >/dev/null 2>&1 && break
    sleep 0.2
  done
  curl -fsS "http://127.0.0.1:${DBG_PORT}/health" >/dev/null 2>&1 || {
    tail -30 "$RUN_DIR/dbgserver.log" >&2 || true
    die "dbgserver did not start."
  }
fi

# ---- static server --------------------------------------------------------
if curl -fsS -o /dev/null "http://127.0.0.1:${WEB_PORT}/" >/dev/null 2>&1; then
  page_title=$(curl -fsS "$GAME_URL" 2>/dev/null | grep -o '<title>[^<]*</title>' | head -1 || true)
  case "$page_title" in
    *jihan*) ;;
    "") warn "Could not verify the page on ${WEB_PORT}; reusing it." ;;
    *) die "Port ${WEB_PORT} is serving something else (${page_title}). Set OJIHAN_WEB_PORT." ;;
  esac
  say "Static server already running on ${WEB_PORT}."
else
  say "Starting static server on ${WEB_PORT}…"
  npx --yes serve -s . -l "$WEB_PORT" >"$RUN_DIR/serve.log" 2>&1 &
  echo $! >"$RUN_DIR/serve.pid"
  for _ in $(seq 1 75); do
    curl -fsS -o /dev/null "http://127.0.0.1:${WEB_PORT}/" >/dev/null 2>&1 && break
    sleep 0.2
  done
  curl -fsS -o /dev/null "http://127.0.0.1:${WEB_PORT}/" >/dev/null 2>&1 || {
    tail -30 "$RUN_DIR/serve.log" >&2 || true
    die "Static server did not start."
  }
fi

# ---- ComfyUI bridge -------------------------------------------------------
# Host-side toggle for portrait.mjs / inspect-image.mjs. The browser toggle is
# the ?mode=comfy URL below (sessionStorage in that tab only).
printf 'comfy\n' >"$RUN_DIR/mode"
if [ -f "$RUN_DIR/comfy.pid" ] && kill -0 "$(cat "$RUN_DIR/comfy.pid")" 2>/dev/null; then
  say "ComfyUI bridge already running."
else
  say "Starting ComfyUI bridge…"
  node bin/comfy-bridge.mjs >"$RUN_DIR/comfy.log" 2>&1 &
  echo $! >"$RUN_DIR/comfy.pid"
  sleep 0.5
  if ! kill -0 "$(cat "$RUN_DIR/comfy.pid")" 2>/dev/null; then
    tail -30 "$RUN_DIR/comfy.log" >&2 || true
    warn "ComfyUI bridge failed to start; image jobs will fail."
  fi
fi
if curl -fsS "${COMFY_URL}/system_stats" >/dev/null 2>&1; then
  say "ComfyUI reachable at ${COMFY_URL}."
else
  warn "ComfyUI is not reachable at ${COMFY_URL}; image jobs will fail until it is."
fi

# ---- OpenCode plugin ------------------------------------------------------
if ! opencode plugin list 2>/dev/null | grep -q 'opencode-monitors'; then
  say "Installing opencode-monitors…"
  opencode plugin add opencode-monitors >/dev/null 2>&1 || die "Could not install opencode-monitors."
  opencode reload >/dev/null 2>&1 || true
  sleep 1
fi

# ---- dedicated game session ----------------------------------------------
say "Preparing OpenCode game session ${SESSION_ID}…"
cat >"$RUN_DIR/session.json" <<JSON
{"id":"${SESSION_ID}","title":"${SESSION_TITLE}","location":{"directory":"${ROOT}"}}
JSON
opencode api post /api/session --data "$(cat "$RUN_DIR/session.json")" >"$RUN_DIR/session.json.out" 2>"$RUN_DIR/session.err" ||
  { cat "$RUN_DIR/session.err" >&2 || true; die "Could not create/reuse the game session."; }

# Are the two game-master monitor commands already running for this session?
monitors_running() {
  [ -f "$MONITORS_FILE" ] || return 1
  node -e '
    let fs = require("fs");
    let [file, sid] = process.argv.slice(1);
    let list;
    try { list = JSON.parse(fs.readFileSync(file, "utf8")); } catch { process.exit(1); }
    let cmds = ["watch-chat.mjs", "watch-npc.mjs"];
    let alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
    let ok = cmds.every(c => list.some(m => m.sessionID === sid && m.status === "running" && m.pid && alive(m.pid) && String(m.command || "").includes(c)));
    process.exit(ok ? 0 : 1);
  ' "$MONITORS_FILE" "$SESSION_ID"
}

if monitors_running; then
  say "Game master monitors are already running."
else
  say "Arming the game master monitors (one model turn)…"
  opencode api post "/api/session/${SESSION_ID}/agent" --data "{\"agent\":\"${AGENT_ID}\"}" >/dev/null 2>"$RUN_DIR/agent.err" ||
    { cat "$RUN_DIR/agent.err" >&2 || true; die "Could not select the '${AGENT_ID}' agent. Is .opencode/agents/${AGENT_ID}.md present?"; }

  bootstrap_prompt=$(cat <<PROMPT
Repo root: $ROOT

Arm exactly these two monitors now with the monitor tool, using these commands verbatim. The monitor tool runs from the OpenCode server's working directory, not the session directory, so each command starts with cd:

1. command: cd '$ROOT' && exec node bin/watch-chat.mjs
   description: Ojihan chat/actions
   filter: ^ACTION_REQUIRED:
2. command: cd '$ROOT' && exec node bin/watch-npc.mjs
   description: Ojihan NPC states
   filter: ^ACTION_REQUIRED:

Call list_monitors first. If both are already running, do not arm anything. Do not read files. Do not do anything after arming. Reply exactly MONITORS_ARMED.
PROMPT
)
  model_args=()
  if [ -n "${OJIHAN_MODEL:-}" ]; then model_args=(--model "$OJIHAN_MODEL"); fi
  opencode run --agent "$AGENT_ID" --session "$SESSION_ID" --auto --title "$SESSION_TITLE" \
    "${model_args[@]}" "$bootstrap_prompt" \
    2>&1 | tee "$RUN_DIR/bootstrap.log" || true

  for _ in $(seq 1 100); do
    monitors_running && break
    sleep 0.2
  done
  if ! monitors_running; then
    warn "The game master did not arm both monitors. See $RUN_DIR/bootstrap.log."
    warn "Attach and fix it with:  opencode --session $SESSION_ID"
    exit 1
  fi
fi

# ---- browser --------------------------------------------------------------
if [ "$OPEN_BROWSER" = 1 ]; then
  if [ -n "${OJIHAN_BROWSER:-}" ]; then
    "$OJIHAN_BROWSER" "$GAME_MODE_URL" >/dev/null 2>&1 &
  elif command -v firefox >/dev/null 2>&1; then
    firefox --new-window "$GAME_MODE_URL" >/dev/null 2>&1 &
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$GAME_MODE_URL" >/dev/null 2>&1 &
  else
    warn "Open $GAME_MODE_URL in your browser."
  fi
fi

cat <<EOF

  Ojihan is up (OpenCode + ComfyUI mode).
    game:     $GAME_MODE_URL
    default:  $GAME_URL  (a normal tab keeps the original prompts/behavior)
    bridge:   http://127.0.0.1:${DBG_PORT}
    comfy:    $COMFY_URL
    session:  $SESSION_ID
    logs:     $RUN_DIR

  Create a new game (or open a save) in the browser. The game master is listening.
  Image generation runs through bin/comfy-bridge.mjs; ComfyUI writes to
  ~/m2/soft/ComfyUI/output/ojihan/ (prefix base or edit).

  Attach to the game master with:
    opencode --session $SESSION_ID

  Ctrl+C shuts down OpenCode, the bridge, monitors, and servers.

EOF

if [ "$MODE" = detach ]; then
  exit 0
fi

trap 'stop_game' EXIT
if [ "$MODE" = attach ] && [ -t 0 ] && [ -t 1 ]; then
  trap 'stop_game; exit 130' INT
  trap 'stop_game; exit 143' TERM
  say "Attaching to the game master session… (exit the TUI to shut everything down)"
  opencode --session "$SESSION_ID" --auto
else
  say "Ojihan is running. Press Ctrl+C to shut everything down."
  while :; do
    sleep 3600 &
    SUPERVISOR_PID=$!
    wait "$SUPERVISOR_PID"
  done
fi
