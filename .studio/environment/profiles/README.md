# Execution profiles

One environment definition serves every profile: [container/Containerfile](../container/Containerfile). See [container execution](../docs/architecture/container.md).

A — Workstation: the canonical image under rootless Podman, the workspace mounted at its own path, the UI in the user's browser on 127.0.0.1:8765. No display, sound card or GPU inside the container; playback happens in the browser.

B — Cloud and CI: the same image. Hosted CI builds and caches it by environment digest. Agent sandboxes run rootless Podman with the host network when user-mode networking is unavailable. Where no container runtime exists at all, `container/fallback-setup.sh` provisions a fallback from the same definition, reported as `fallback`.

C — AI compute: design only. A GPU is never required; any accelerated capability would be an optional, separately qualified addition. No models are installed or downloaded by Mia.
