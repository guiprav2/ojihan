# OpenCode + ComfyUI mode

This is an **optional** way to play Ojihan. The default game is unchanged: it
still uses the original prompts and whatever external harness you point at the
debug bridge. This mode exists to remove two dependencies:

- **OpenCode instead of Claude Code / Codex.** OpenCode is provider-agnostic:
  DeepSeek, OpenAI, Anthropic, a local model, or any other configured provider.
  No subscription to a specific coding agent is required.
- **ComfyUI instead of a hosted image service.** Images are generated locally,
  including NSFW models if you choose them. The cost is setup: ComfyUI must be
  running, the model weights must be downloaded, and the two workflows must be
  available.

The entry point is [`run-opencode-comfyui.sh`](../run-opencode-comfyui.sh). It is
not the intended way to run the project; think of it as a self-contained local
harness mode.

## Architecture

```
Browser game
  │  ws://127.0.0.1:8783/ojihan
  ▼
bin/dbgserver.mjs  ──  .ojihan-dbg/events.ndjson
  │  RPC (game state, chat, phone, closet, …)
  ▲
  │  ACTION_REQUIRED lines
  │
opencode-monitors
  ├─ watch-chat.mjs   chat, moves, phone, setup, bag, sleep, day, …
  └─ watch-npc.mjs    NPC state-machine wakeups
        │
        ▼
OpenCode game-master session
  agent: .opencode/agents/ojihan.md
  model: whatever provider/model OpenCode is configured with
        │
        │  curl POST /rpc
        ▼
bin/dbgserver.mjs

Image path, separate from the text agent:

Browser POST /portrait
  → dbgserver queues a gen job and emits
    { type:"gen", op:"request", id, kind, n, aspect, prompt, refs }
  → bin/comfy-bridge.mjs tails the event log
  → ComfyUI :8188
  → POST /gen/respond?id=…
  → browser stores the image in the save's VFS
```

### Why the image work is not done by the agent

The meta-NPC is good at prose and state, not at deterministic file plumbing. The
bridge handles image jobs directly because it must:

- upload 0–3 reference images to ComfyUI,
- patch the workflow's prompt, width, height, seed, and `LoadImage` nodes,
- poll `/history`, fetch `/view`, and post the bytes back,
- do that for `n = 1, 2, 4` candidates within the game's 10-minute timeout,
- and never add any of that to the model's context or latency.

`bin/watch-gen.mjs` still exists for debugging, but the game master does not arm
it in this mode. The agent is told that image generation is automatic.

### Why two workflows

The game has two genuinely different image jobs:

- **Text-to-image** (`ojihan-base-turbo.json`): new-game avatar, player portrait,
  NPC portraits. These are SDXL/Danbooru-tag prompts. The base model is an anime
  checkpoint with the Anima-2.9B turbo LoRA, 8 steps, and CFG 1.
  `ojihan-base.json` remains as the slower 30-step/CFG 5 fallback.
- **Image edit** (`ojihan-edit.json`): phone photos, refinements, mirror/outfit
  images, and the player's wardrobe base. These carry 1–2 references and use
  full natural-language instructions. Qwen-Image-Edit preserves the character
  while changing pose, clothes, or framing.

Routing is by reference count: no refs → base, one or more refs → edit. That
matches the game's own prompt split.

## The opt-in toggle

Nothing in this mode should affect the default game.

- **Browser:** `run-opencode-comfyui.sh` opens
  `http://127.0.0.1:8794/?mode=comfy`. That page sets
  `sessionStorage.ojihanMode = "comfy"` for the tab; navigation inside the tab
  keeps it. A normal tab opened without that query keeps the original behavior.
  Open `?mode=default` to reset a tab.
- **Host helpers:** `run-opencode-comfyui.sh` writes `.ojihan-run/mode` with
  `comfy`. `bin/portrait.mjs` and `bin/inspect-image.mjs` use tag prompts only
  when that file says `comfy`; otherwise they use the original prose prompts.
- **Bridge:** `bin/comfy-bridge.mjs` refuses to start unless
  `.ojihan-run/mode` says `comfy`, so it cannot accidentally run in a default
  game.
- **Controllers:** `controllers/NewGame.js` branches on the tab mode;
  `controllers/Life.js` stores `appearance_tags` only in this mode;
  `controllers/Saves.js` reads the `?mode=comfy` query.
- **Shutdown:** Ctrl+C in the attached TUI, normal TUI exit, and
  `./run-opencode-comfyui.sh --stop` stop the monitors, delete the game session,
  stop the bridge and both game servers, and remove the mode file.

The preset's `appearance_tags` and the profile's `appearance_tags` are inert
outside this mode.

## Prompt contract

| Job | Workflow | Prompt style | Refs |
|---|---|---|---|
| New-game avatar | base | SDXL/Danbooru tags | 0 |
| Player portrait | base | SDXL/Danbooru tags | 0 |
| NPC portrait | base | SDXL/Danbooru tags | 0 |
| Phone photo | edit | full sentences + outfit + edit instruction | 1 (body preferred, else face) |
| Phone refine | edit | full sentences | 1–2 selected photos |
| Mirror/outfit | edit | full sentences + outfit + edit instruction | 1 (body preferred) |
| Wardrobe base | edit | full sentences | 1 (face portrait) |
| Item inspect | base-realistic or edit | tags if t2i; sentences if editing | 0–1 |

Rules enforced in this mode:

- All text-to-image prompts are tags. `NewGame.prompt()` uses
  `presets/ojihan/preset.yaml` → `player.appearance_tags` while the prose
  "How he looks" field is untouched. If the player rewrites it, their text is
  sent; use tags there for the best result.
- `bin/portrait.mjs` requires `appearance_tags` for a text-to-image portrait and
  refuses to send prose to the base workflow.
- The bridge rejects `phone`, `phone_refine`, and `mirror` jobs with no
  reference. They are edits; there is no natural-language t2i fallback.
- Natural language remains only for edit jobs and for the wardrobe-base prompt.

The base checkpoint is an anime model; the example prompt is:

```text
masterpiece, best quality, highly detailed, highres, 1boy, solo, femboy,
androgynous, pretty face, adult, 18 years old, university student, head and
shoulders portrait, looking at viewer, soft smile, upper body, nude, no clothes,
bare shoulders, bare chest, topless, collarbone, slim, soft facial features,
big brown eyes, long eyelashes, glossy black hair, shoulder-length hair,
pink hair streak, mole under eye, smooth skin, long legs, pastel bedroom,
fairy lights, plushies, soft pink lighting, indoors, window, anime style,
soft anime-inspired illustration, clean linework, pastel colors
```

The explicit `nude` tags are part of the avatar request. The preset prose still
describes the character for the meta-NPC and for the wardrobe-base edit.

## ComfyUI setup

Tested with **ComfyUI 0.46.0** at `http://127.0.0.1:8188`. The bridge also works
against another local port via `OJIHAN_COMFY_URL`.

### Model files

The workflows reference these exact filenames. Download them from the sources
you use and place them where ComfyUI can see them; if you rename a file, update
the loader node in the workflow.

| File | ComfyUI folder | Loader | Used by | Approx. size |
|---|---|---|---|---|
| `One obsession_anima29B_v2.safetensors` | `models/diffusion_models` (or `unet`) | `UNETLoader` | base t2i | ~5.8 GB |
| `qwen_3_06b_base.safetensors` | `models/text_encoders` | `CLIPLoader` (`type: stable_diffusion`) | base t2i | ~1.2 GB |
| `Qwen_Image-VAE.safetensors` | `models/vae` | `VAELoader` | base t2i | ~250 MB |
| `Anima-2.9B_Turbo-BF16.safetensors` | `models/loras` | `LoadLoraModel` | base t2i | ~150 MB |
| `Qwen-Rapid-AIO-NSFW-v23.safetensors` | `models/checkpoints` | `CheckpointLoaderSimple` | edit | ~28 GB |

The turbo LoRA is applied model-only at strength 1 before the KSampler. It is the
default base workflow; the non-turbo base is still available by setting
`OJIHAN_COMFY_BASE=comfy-workflows/ojihan-base.json`.

The Qwen checkpoint is an all-in-one Qwen-Image-Edit 2511 merge (Lightning
8-step + edit LoRA baked in); it is an **edit** model, not a text-to-image model.
The base checkpoint is the t2i model.

If you keep models outside ComfyUI's own `models/` tree, add an
`extra_model_paths.yaml` entry. For example:

```yaml
ojihan:
  base_path: /path/to/comfy_models
  checkpoints: checkpoints
  diffusion_models: diffusion_models
  text_encoders: text_encoders
  vae: vae
  loras: loras
```

### Nodes / custom nodes

The workflows use core ComfyUI nodes only, including
`TextEncodeQwenImageEditPlus`, `SaveImageAdvanced`, `UNETLoader`, `CLIPLoader`,
`CheckpointLoaderSimple`, `LoadLoraModel`, `KSampler`, `EmptyLatentImage`,
`VAEDecode`, `ConditioningZeroOut`, `CLIPTextEncode`, and `LoadImage`.

If a node is missing, update ComfyUI; 0.46.0 is known to have these. No custom
node pack is required for the workflows as shipped.

### Workflow files

Both are **API-format** workflows (`Save (API Format)`), not UI-format exports.

- [`comfy-workflows/ojihan-base-turbo.json`](../comfy-workflows/ojihan-base-turbo.json)
  — the default base workflow.
  - `UNETLoader` / `CLIPLoader` / `VAELoader` for the base model.
  - `LoadLoraModel` applies `Anima-2.9B_Turbo-BF16` model-only at strength 1
    before the KSampler.
  - Positive `CLIPTextEncode`; negative `ConditioningZeroOut` (no negative
    prompt).
  - `KSampler`: 8 steps, CFG 1, `euler`, `simple`.
  - `EmptyLatentImage` supplies width/height and the batch size.
  - `SaveImageAdvanced` writes `ojihan/base`.
- [`comfy-workflows/ojihan-base.json`](../comfy-workflows/ojihan-base.json) —
  the slower fallback: 30 steps, CFG 5, `euler_ancestral`, a real negative
  prompt. Use `OJIHAN_COMFY_BASE=comfy-workflows/ojihan-base.json` to select it.
- [`comfy-workflows/ojihan-edit.json`](../comfy-workflows/ojihan-edit.json)
  - `CheckpointLoaderSimple` for the Qwen AIO checkpoint.
  - Three `LoadImage` nodes wired into
    `TextEncodeQwenImageEditPlus` (`image1`/`image2`/`image3`).
  - `KSampler`: 4 steps, CFG 1, `euler`, `simple`.
  - `ConditioningZeroOut` negative.
  - `SaveImageAdvanced` writes `ojihan/edit`.

The bridge finds the `KSampler`, `EmptyLatentImage`, the positive conditioning
node, and the `LoadImage` slots by class/link, not by hardcoded node IDs. If you
edit the workflows, keep those classes and connections intact. Unused
`LoadImage` nodes are removed for jobs with fewer references.

### Resolution and candidates

The game sends an aspect string (`2:3` for almost everything, `1:1` for item
inspect) and `n` (`1`, `2`, or `4`). It does not send width/height or seeds.

The bridge targets about 1.5 MP:

- `2:3` → **1008×1512**
- `1:1` → **1224×1224**
- other aspects → rounded to multiples of 8

For `n > 1`, it runs the workflow sequentially with a random seed per image,
collects all results, then posts them atomically. A bridge job times out after
9 minutes; the game allows 10.

Outputs land in ComfyUI's output directory:

```text
<ComfyUI>/output/ojihan/base_00001.png
<ComfyUI>/output/ojihan/edit_00001.png
```

The bridge fetches them through `/view`, so the exact filesystem path does not
matter to the game.

## OpenCode setup

1. Install OpenCode and configure a provider/model (DeepSeek, local, or any
   other). `opencode models` lists what is available.
2. Run `./run-opencode-comfyui.sh`. It installs the `opencode-monitors` plugin if
   needed, creates/reuses the `ses_ojihan_game` session with the
   `.opencode/agents/ojihan.md` agent, and asks the agent to arm the two
   persistent monitors.
3. Start/keep ComfyUI running. The script checks it and warns if
   `http://127.0.0.1:8188` is unreachable.
4. The script opens the `?mode=comfy` tab and attaches the game-master TUI.
5. Ctrl+C (or exiting the TUI) shuts everything down. `--no-attach` leaves the
   servers and session running; `--stop` shuts them down later.

`OJIHAN_MODEL=provider/model` overrides the model for the game-master session.
`OJIHAN_COMFY_URL` changes the ComfyUI URL. `OJIHAN_WEB_PORT` changes the static
server port.

The agent has shell access for `curl`/node commands, the monitor tools, and
read access, but is denied editing, subagents, web fetch/search, and the browser
tool. It is told to keep the story in `meta/notes.yaml` and NPC memories, so a
fresh session can continue from the save.

## Image job types in detail

- **`newgame`** — t2i avatar candidates. The player picks one; it becomes
  `player/ref`.
- **`phone`** — edit from `player/body` (preferred) or `player/ref`; the prompt
  describes a mirror selfie and the outfit. The game appends `ONLY_THESE` and
  the “strip every garment from the reference” instruction.
- **`phone_refine`** — edit from the selected photos and a natural-language
  change (“now sitting on the bed”).
- **`mirror`** — edit from the wardrobe base/face; full-body mirror selfie in the
  current outfit (or a boutique fitting room).
- **`player_body_needed`** — not a `/portrait` job. The bridge catches the
  `player/body_needed` event, runs the edit workflow from `player/ref` with the
  wardrobe-base prompt, calls `player.setBody`, then `game.set` to refresh the
  UI.
- **NPC/player portraits and item inspect** — harness-side helpers
  (`bin/portrait.mjs`, `bin/inspect-image.mjs`). NPC portraits are optional
  (silhouettes otherwise). Item inspect in this mode uses tag prompts; a
  realistic t2i workflow (for example Krea2/Juggernaut) is a sensible future
  addition if you want photoreal object close-ups.

## Tested

- Turbo base workflow: 8 steps at CFG 1, 1008×1512 PNG, `base_00001.png`.
  Tested with one batch of four and with `n=5` (4 + 1) on a 16 GB card.
- Edit workflow: 1008×1512 PNG, `edit_00001.png`; a reference portrait was
  changed to a full-body mirror selfie in a cream sweater and navy skirt while
  keeping the face, hair, and style.
- Both were posted back through `/gen/respond` and accepted by the game.

The base model can produce a feminine character from a generic `1boy` prompt.
The game's real prompt includes `femboy`/`androgynous`/the player's tags; if the
result still leans feminine, strengthen the tags. The turbo base uses
`ConditioningZeroOut`, so it has no negative prompt; the fallback base workflow
still has its quality/anatomy negative.

## Limitations

- ComfyUI itself is external: the script does not start or stop it, and it does
  not download models.
- The Firefox window/tab is not closed by the script; the page simply loses its
  bridge.
- The game session is deleted on shutdown. Continuity is preserved in
  `meta/notes.yaml`, NPC memories, and the save VFS, not in the OpenCode
  conversation.
- NSFW model choice, licenses, and local content rules are the operator's.
- The edit workflow is only as consistent as the reference chain: the avatar
  becomes `player/ref`, the wardrobe base is generated from it, and phone/mirror
  jobs prefer the body base.
