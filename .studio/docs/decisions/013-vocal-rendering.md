# ADR 013 · Mia owns the vocal timeline

Add optional vocal fields to the v2 manifest. A Voice identifies a performer and selects a rendering profile. An arrangement-owned Vocal Track reuses existing mixer controls. Its Phrases retain text, language, delivery, beat position, and explicit duration windows independent of generated audio. v1 and instrumental v2 remain readable. The execution view carries vocal lanes into the same production pipeline and omits them from MIDI note export.

Use optional eSpeak NG formant speech for the initial local integration. It runs headlessly in an isolated process, requires no trained voice model, and can be used without changing Mia's Python lock. Synthesize each phrase at native speed, convert to the existing 48 kHz stereo pipeline, and place it at the authored sample boundary. A phrase that does not fit fails clearly. Silence fills unused space. Do not pitch-shift speech to claim singing.

Keep engine settings, native fingerprints and cache policy at the adapter boundary. Evaluate singing separately with language-capable pronunciation, suitable voicebank terms and real note-controlled synthesis. See the [vocal architecture](../architecture/vocals.md).
