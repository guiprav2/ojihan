#!/usr/bin/env bash
# Convenience entry point for the optional OpenCode + ComfyUI local harness mode.
# The actual implementation lives in run-opencode-comfyui.sh.
exec "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/run-opencode-comfyui.sh" "$@"
