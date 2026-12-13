# Ojihan

A Webfoundry game: Yuki’s day in Sakuragaoka. Play in the browser; an external LLM harness drives NPCs, narration, and image generation through a local debug bridge.

For Webfoundry IDE / `wf` editing rules, see [`AGENTS.md`](./AGENTS.md).

## Optional local harness mode (OpenCode + ComfyUI)

This setup is switched on only by `run-opencode-comfyui.sh`. Without it the game keeps its
original prompts and harness behavior; the ComfyUI bridge, tag-style t2i
prompts, and OpenCode agent are not used. A normal tab opened without
`?mode=comfy` stays on the original behavior.

On a machine with Node, OpenCode, and Firefox:

```bash
./run-opencode-comfyui.sh
```

It installs the Node dependency if needed, starts the debug bridge, the static
game server, and the ComfyUI image bridge, ensures the `opencode-monitors`
plugin is installed, creates or reuses the `ses_ojihan_game` OpenCode session
with the Ojihan meta-NPC agent
([`.opencode/agents/ojihan.md`](./.opencode/agents/ojihan.md)), arms the two
watchers as persistent monitors, opens the game in Firefox, and attaches to the
game-master TUI.

Useful flags: `--no-attach` (start everything, print the attach command and
leave it running), `--no-browser`, and `--stop` (stop the servers, ComfyUI
bridge, monitors, and game session). When the attached game-master TUI exits —
including Ctrl+C — the wrapper runs the same shutdown, so nothing is left
running. ComfyUI itself is expected to be running at `http://127.0.0.1:8188`;
override that with `OJIHAN_COMFY_URL`.

See [`docs/opencode-comfyui.md`](./docs/opencode-comfyui.md) for the internal
flow, the opt-in toggle, prompt rules, the exact ComfyUI model files and
folders, the two workflows, and the limitations.

## Quick start (play + harness)

From the project root, start these long-running processes, then open the game in a browser.

### 1. Game server (static SPA)

Serves the Webfoundry shell with SPA fallback (keeps `?save=` on clean paths). Any static server with an SPA fallback works; for example:

```bash
npx --yes serve -s . -l 8794
```

Then open `http://127.0.0.1:8794/` (or whatever host/port you chose).

### 2. Debug bridge

HTTP + WebSocket bridge between the browser client and the harness (default port **8783**).

```bash
npm run dbgserver
# → http://127.0.0.1:8783
# → ws://127.0.0.1:8783/ojihan
```

```bash
curl -s http://127.0.0.1:8783/health
```

Runtime state lives under `.ojihan-dbg/` (`events.ndjson`, `meta.json`, `gen/`, …).

If the port is stuck:

```bash
npm run dbgserver:restart
```

### 3. Watch monitors

Three watchers tail `.ojihan-dbg/events.ndjson` and print `ACTION_REQUIRED: …` lines for the harness to handle. Run each in its own terminal (or redirect stdout to a log file):

```bash
npm run watch-chat   # chat, moves, acts, phone, game_setup, body_needed, …
npm run watch-npc    # npc_state_due (schedules / durations)
npm run watch-gen    # gen_request (image jobs → /gen/respond)
```

You can also combine their outputs yourself (e.g. `tee`, a small shell loop) and alert if `dbgserver` or a watcher dies.

## What each piece does

| Piece | Default | Role |
|--------|---------|------|
| Static SPA server | port **8794** (example) | Game UI (saves in the browser’s IndexedDB) |
| `dbgserver` | port **8783** | RPC (`POST /rpc`), event log, image job queue |
| `watch-chat` | stdout | Player chat, moves, setup, phone, bag, … |
| `watch-npc` | stdout | NPC state machine wakeups |
| `watch-gen` | stdout | Portrait / mirror / phone image jobs (debugging; the bridge handles them) |

The browser connects to the bridge when a save is open (`clientConnected` in `.ojihan-dbg/meta.json`). RPC fails until a game tab is linked.

## Image generation (ComfyUI mode)

This section applies only to the opt-in `run-opencode-comfyui.sh` mode. Without it, the original
prompt helpers and any external harness keep working as before.

`bin/comfy-bridge.mjs` fulfils `POST /portrait` jobs automatically with a local
ComfyUI server at `http://127.0.0.1:8188` (override with
`OJIHAN_COMFY_URL`). `run-opencode-comfyui.sh` writes the host toggle `.ojihan-run/mode` and
starts the bridge; `--stop` removes it.

- No reference images → `comfy-workflows/ojihan-base-turbo.json` (SDXL/Danbooru-
  tag text-to-image; new-game, player, and NPC portraits). It applies
  `Anima-2.9B_Turbo-BF16` model-only at strength 1, uses 8 steps at CFG 1, has
  no negative prompt, and batches up to four candidates at once (`n=5` → 4 + 1).
  The older 30-step base remains available via
  `OJIHAN_COMFY_BASE=comfy-workflows/ojihan-base.json`.
- One to three references → `comfy-workflows/ojihan-edit.json` (Qwen
  full-sentence image edit; phone, mirror, refinements, wardrobe base).
- Keep the styles separate: **all text-to-image prompts are SDXL/Danbooru
  tags**; natural-language sentences are only for image **edits**. The bridge
  routes by reference count, which matches the game's own prompt split, and it
  refuses phone/mirror jobs without a reference instead of falling back to
  natural-language t2i.
- The item-inspect prompt is natural-language and realistic; it does not belong
  to the anime base workflow. Inspect pictures remain harness-side/optional
  until a realistic t2i workflow (Krea2/Juggernaut) is added.
- The bridge sets the prompt, width/height (about 1.5 MP at the requested
  aspect), a random seed, and the reference images. Unused `LoadImage` nodes are
  removed. It then submits to ComfyUI, waits for the history, and posts each
  result to `/gen/respond`.
- Outputs land in `~/m2/soft/ComfyUI/output/ojihan/` with prefix `base` or
  `edit`.
- The bridge also handles `player_body_needed` by generating the wardrobe base
  with the edit workflow and calling `player.setBody`.

If ComfyUI is down, jobs fail with a clear error instead of hanging. The manual
endpoints are still available:

```bash
# one or more images until n is reached
curl --data-binary @out.jpg -H 'content-type: image/jpeg' \
  'http://127.0.0.1:8783/gen/respond?id=<id>'

# or fail
curl -X POST 'http://127.0.0.1:8783/gen/fail?id=<id>&error=<short reason>'

# list waiting jobs
curl -s http://127.0.0.1:8783/gen/pending
```

Prompt helpers for harness-side NPC portraits and item inspection (they print a
JSON prompt + apply steps):

```bash
node bin/portrait.mjs --player
node bin/portrait.mjs --player-body
node bin/portrait.mjs --key <npc>
node bin/inspect-image.mjs --item <bag id> --prompt "…"
```

## Harness RPC

```bash
curl -s http://127.0.0.1:8783/rpc -H 'content-type: application/json' \
  -d '{"op":"ops","args":{},"timeoutMs":8000}'

curl -s http://127.0.0.1:8783/rpc -H 'content-type: application/json' \
  -d '{"op":"chat.say","args":{"from":"narrator","text":"…"},"timeoutMs":15000}'
```

Wake types and expected replies (`npc.create`, `phone.say`, `game.setupDone`, `player.wake`, …) are documented in the headers of `bin/watch-chat.mjs` and `bin/watch-npc.mjs`.

## Saves

Each save is its own IndexedDB database (`ojihan-save-<id>`) plus a row in the `ojihan-saves` registry. Opening or creating a save uses a full navigation to `/game?save=<id>` so the Life controller does not keep a previous save in memory.

## Check that everything is up

```bash
ss -tlnp | grep -E '8783|8794'    # or your chosen ports
curl -s http://127.0.0.1:8783/health
pgrep -af 'bin/(dbgserver|watch-chat|watch-npc|watch-gen)\.mjs'
```
