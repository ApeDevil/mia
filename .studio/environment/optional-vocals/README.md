# Voice runtimes and models

The voice runtimes are the canonical image's **vocal add-on**: build and run it with `MIA_PROFILE=vocal` and `mia update` (see [container execution](../../docs/architecture/container.md#profiles)); the default studio profile and the headless core profile do not contain them and report the add-on as missing. Their models are not: they stay in persistent storage on the workstation and are mounted read-only. Neither the image, the application nor CI downloads a voice model. Mia's base functions, including replay of retained takes, work without any model.

| Runtime | In the image | Model, mounted from persistent storage |
|---|---|---|
| eSpeak NG 1.52.0 | `libespeak-ng1`, `espeak-ng-data` | none (rule-based) |
| Piper 1.8.0, ONNX Runtime 1.32.0 | own environment `/opt/mia/piper` (`container/piper-requirements.txt`, hash-pinned) | `MIA_PIPER_MODELS`: a folder with the pinned `.onnx`, `.onnx.json` and model cards |
| Chiaki v1.6 (DiffSinger through headless OpenUtau) | runner built from the pinned sources below with `ou-render.patch` and `openutau-core.patch`; .NET runtime 10.0.15; `render`, `provenance.json` and both upstream notices in `/opt/mia/diffsinger` | `MIA_DIFFSINGER_BANK`: the extracted original `Chiaki/` folder |

Set the model folders in `.studio/state/container.env`, for example `MIA_DIFFSINGER_BANK=/path/to/Chiaki` and `MIA_PIPER_MODELS=/path/to/piper-models`, then `mia restart`. `mia doctor`, `./music mia vocal_capabilities` and **Library → Voices** report a missing or mismatched model as unavailable.

## Pinned sources

- Headless wrapper (MIT): [r3coder/openutau-mcp](https://github.com/r3coder/openutau-mcp/tree/22a1d66ef6102b19f56fb6e190584f72f1341ac1) at `22a1d66ef6102b19f56fb6e190584f72f1341ac1`, with [OpenUtau](https://github.com/openutau/OpenUtau/tree/2005b9670ac312aaf0bbf2b42767fb70fe9185dd) at `2005b9670ac312aaf0bbf2b42767fb70fe9185dd` in `external/OpenUtau`, built with .NET SDK 10.0.404 (the `diffsinger-runner` stage of the Containerfile). The runner uses CPU ONNX Runtime 1.24.4. The wrapper takes the derived USTX and an output WAV basename and writes `<basename>_voice.wav`.
- Chiaki bank: the [publisher's pinned ZIP](https://huggingface.co/chiakic/chiaki-diffsinger/tree/e45b10558b811d898cd7a2ba38b793ddfd5a382f); verify the archive SHA-256 in `provenance.json` and keep the publisher's terms, vocoder license and notices. The 451,335,914-byte archive unpacks to 514,912,205 bytes; one phrase needs about 1.22 GiB peak memory. Choral rendering uses one worker at a time.
- Piper models: either pinned medium model with its `.onnx.json` from the [exact voice revision](https://huggingface.co/rhasspy/piper-voices/tree/7d1912925c997866f80a3948d2122926c87a6058); each has 63,221,984 weight bytes and took about 254 MiB peak memory. See the [model and output terms](../../docs/governance/voice-licensing.md).

A container-built runner has its own fingerprint, so its synthesis cache entries are separate from a workstation-built runner's. Retained takes are bound to the intent Mia computes, not to the runner, and replay exactly without any runtime. Containerization does not make DiffSinger deterministic.
