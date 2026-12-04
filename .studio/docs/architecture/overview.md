# Studio architecture

The authoritative graph is Work → Arrangement → Production → Tracks → Instruments and note events. A strict Pydantic schema emits JSON Schema. An explicit, fixed acyclic route graph maps each track to classical or electronic, then master. Unknown routes fail validation; arbitrary buses and sidechains are deferred.

Python loads and validates this graph, verifies source assets, emits Mido multitrack MIDI, and renders each track sequentially to bound memory. Faust and Surge run in DawDreamer. sfizz is built as a shared library; a thin ctypes adapter schedules MIDI in sample-accurate blocks and supplies audio to DawDreamer. This is an intentional adapter choice: Ubuntu has no sfizz plugin package, and the official source release builds without a GUI. It is the real sfizz engine, not a custom sampler.

Pedalboard applies high/low-pass filtering and reverb; explicit stereo balance, gain and piecewise-linear expression follow. Stems contain that processing. Classical/electronic sums feed a DawDreamer graph and a headroom gain. Pedalboard compression precedes FFmpeg two-pass loudnorm delivery. FFmpeg was added to true-peak/loudness control rather than implementing a custom limiter. Both unmastered and final masters are retained. Stems do not reconstruct the mastered file; the mix manifest records the shared headroom factor.

Ardour 9.0's Lua engine creates tracks and saves a native skeleton. A bounded XML adapter inserts portable audio sources and regions, then the Lua engine reopens and checks the projection. This version lacks the desired source-creation bindings. The adapter is version-specific and native MIDI/plugin editing is deferred; separately exported MIDI remains editable. Export refuses overwriting an existing session.

All of this runs in the canonical container ([container execution](container.md)). It replaced the earlier project-local installation (`.local/root` with extracted Ubuntu packages, `.python`, `.venv`, `.local/plugins`, `.local/sfizz-build`); the image keeps that runtime layout at `/opt/mia/runtime` so references and checksum keys are unchanged.
