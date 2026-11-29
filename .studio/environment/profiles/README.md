# Execution profiles

A — Local Studio: Ubuntu 26.04 x86_64, project-local desktop apps and library paths, user-selected PipeWire/JACK/ALSA backend. No system audio settings changed.

B — Cloud Studio: Python 3.12, locked wheels, sfizz shared library, Surge VST3, Faust embedded in DawDreamer, pinned CC0 assets. No display, sound card, GPU or Docker needed. Native plugin loading needs Linux runtime libraries. Use 2 build jobs and sequential track renders; actual peak memory and cloud smoke evidence are reported separately. A prepared cache is required if internet is restricted.

C — AI Compute Studio: design only. GPU driver/backend, model access, code/weight licenses, memory budgets and output rights must be verified before model adoption. RTX 3070 hardware was enumerated locally but nvidia-smi could not reach its driver. No models installed.
