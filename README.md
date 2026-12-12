# Ojihan

A Webfoundry game: Yuki’s day in Sakuragaoka. Play in the browser; an external LLM harness drives NPCs, narration, and image generation through a local debug bridge.

For Webfoundry IDE / `wf` editing rules, see [`AGENTS.md`](./AGENTS.md).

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
| `watch-gen` | stdout | Portrait / mirror / phone image jobs |

The browser connects to the bridge when a save is open (`clientConnected` in `.ojihan-dbg/meta.json`). RPC fails until a game tab is linked.

## Image generation (harness)

`POST /portrait` from the game queues a job; `watch-gen` emits `gen_request`. Fulfill with whatever image model you use, then:

```bash
# one or more images until n is reached
curl --data-binary @out.jpg -H 'content-type: image/jpeg' \
  'http://127.0.0.1:8783/gen/respond?id=<id>'

# or fail
curl -X POST 'http://127.0.0.1:8783/gen/fail?id=<id>&error=<short reason>'

# list waiting jobs
curl -s http://127.0.0.1:8783/gen/pending
```

Outfit gens prefer `player/body` (wardrobe base: black bra + panties) over the face portrait. On new games, generate that base for `game_setup` / `player_body_needed` and store it with `player.setBody`.

Prompt helpers (print a JSON prompt + apply steps; avoid running them as a blocking subprocess of the same process that must answer `/gen/respond`):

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
