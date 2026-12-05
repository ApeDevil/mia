# ADR 014 · Mia owns the voices of native Graph Instruments

**Context.** Sampled Graph Instruments (0.5) render a graph once and let sfizz play the sample. They cannot follow a gate, release, per-note pitch or modulation. DawDreamer's Faust processor offers polyphony through its MIDI voice path, but that path takes voice allocation, stealing and note-off handling out of Mia. A first-frame voice-steal defect seen there in earlier qualification made notes starting together at frame 0 unreliable. DawDreamer also resets processor state on every `render()` call, so a Track cannot be rendered in chunks with continuous state.

**Decision.** A native Graph Instrument is a version-2 Sound Graph bound to an Instrument (`engine: graph`) by an exact revision pin. Mia, not the engine, owns the voice lifecycle:

* Each performed note becomes one voice with exact onset, note-off and end frames from the TimeMap (sample-accurate). A voice ends at its release horizon (the longest gated release after note-off in seconds or beats, the longest triggered envelope after note-on, plus a declared tail) followed by a 240-frame termination fade. A slot is reused only after that.
* The generated Faust *voice program* holds one copy of the per-voice nodes per slot. A DawDreamer playback processor feeds each slot its gate × velocity, pitch in Hz and expression signals; the global beat signal is shared. The MIDI voice path is never used, so the first-frame defect cannot occur.
* Voice sources are silent outside their voice's life and per-voice filters reset their state at the voice's onset, so every note starts from rest and repeated notes are identical apart from their inputs.
* Voices are summed in float64 in slot order without normalization. An optional *global* program processes the sum after an explicit Voice mix node.
* At capacity the default policy **refuses** the realization and names the position. **Steal** (released voices first, then the oldest onset, with a 5 ms fade) and **legato** (one voice continues without a new attack) are explicit choices; every steal and legato transition is reported.
* Slots render in groups bounded by input memory, each from frame 0, inside a worker subprocess with CPU, address-space and wall-clock limits.

The graph contract gains typed signal domains (audio, stereo, control, frequency, gate), musical input nodes, gated and beat-relative envelopes, pitched band-limited oscillators, multi-source modulation with static range checks (no clamping), explicit stereo nodes with a constant-power pan for mono sources and the Production linear balance law, and per-note expression inputs. Version-1 graphs, their registry and every sampled Instrument are unchanged.

**Consequences.** Realization is offline and deterministic within one CPU class (Faust LLVM JIT); it is not real-time synthesis. Cost grows with simultaneous voices; the stage identity covers the effective graph, generated programs, binding and execution contract, so unchanged Tracks reuse their stages. Feedback, user DSP, plugin hosting, MPE input and neural instruments stay out of scope. See [sound construction](../architecture/sound-graphs.md#native-graph-instruments).
