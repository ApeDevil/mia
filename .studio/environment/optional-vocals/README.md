# Optional Ubuntu CPU vocal runtimes

Mia's frozen Python installation handles instrumental work and can replay existing retained vocal takes independently of these runtimes. Acquire runtimes and models explicitly. Neither the application nor CI provisions voice models.

## eSpeak NG

Install the distribution packages `libespeak-ng1` and `espeak-ng-data` separately. Mia was checked against eSpeak NG 1.52.0 on Ubuntu x86-64. For a custom location set `MIA_ESPEAK_LIBRARY` to the library and `MIA_ESPEAK_DATA` to the `espeak-ng-data` directory. The measured benchmark process peaked near 112 MiB RSS, including resampling, and needed no trained weights. The packaged voice data occupied about 24 MB.

## Piper

Create a separate Python 3.12 virtual environment, then explicitly install `piper-tts==1.8.0` and `onnxruntime==1.32.0`. Point `MIA_PIPER_PYTHON` to that environment's Python. Download either pinned medium model and its adjacent `.onnx.json` from the [exact voice revision](https://huggingface.co/rhasspy/piper-voices/tree/7d1912925c997866f80a3948d2122926c87a6058). Preserve each model card. Place those files in `MIA_PIPER_MODELS`. The two supported models each have 63,221,984 weight bytes and took about 254 MiB peak RSS in the local CPU benchmark. See the [model and output terms](../../docs/governance/voice-licensing.md).

## Chiaki v1.6

Build the optional headless wrapper using .NET SDK 10.0.404. Clone the MIT-licensed [headless source](https://github.com/r3coder/openutau-mcp/tree/22a1d66ef6102b19f56fb6e190584f72f1341ac1) at commit `22a1d66ef6102b19f56fb6e190584f72f1341ac1`. Check out [OpenUtau](https://github.com/openutau/OpenUtau/tree/2005b9670ac312aaf0bbf2b42767fb70fe9185dd) at `2005b9670ac312aaf0bbf2b42767fb70fe9185dd` inside its `external/OpenUtau` directory. Normalize the OpenUtau project XML to LF for the patch. With `MIA_VOCAL_RECIPE` set to the absolute path of this directory, run the following from the headless source root.

```bash
sed -i 's/\r$//' external/OpenUtau/OpenUtau.Core/OpenUtau.Core.csproj
patch -p1 < "$MIA_VOCAL_RECIPE/ou-render.patch"
patch -d external/OpenUtau -p1 < "$MIA_VOCAL_RECIPE/openutau-core.patch"
dotnet build src/OuRender.csproj -c Release
```

Put the resulting contents of `src/bin/Release/net10.0/linux-x64/` in `runner/` under your chosen local `MIA_DIFFSINGER_HOME`. Extract the matching .NET 10.0.15 runtime into `dotnet/` there. Copy this directory's `render`, `provenance.json` and both upstream notices into `MIA_DIFFSINGER_HOME`. The wrapper accepts two arguments, the derived USTX and the requested output WAV basename. It emits the OpenUtau stem at `<basename>_voice.wav`. This build uses CPU ONNX Runtime 1.24.4.

Download the [publisher's pinned ZIP](https://huggingface.co/chiakic/chiaki-diffsinger/tree/e45b10558b811d898cd7a2ba38b793ddfd5a382f), verify the archive SHA-256 in `provenance.json` and extract its original `Chiaki/` directory into `MIA_DIFFSINGER_HOME`. Keep the publisher's terms, vocoder license and notices. The 451,335,914-byte archive unpacked to 514,912,205 bytes. The local one-phrase render used about 1.22 GiB peak RSS. Choral rendering uses one local worker at a time. Leave working space for derived audio and disposable caches.

Run `./music mia vocal_capabilities` and `./music library list --kind voice` after installation. A missing or mismatched model reports unavailable. The same controls appear under **Library → Voices** in the loopback app. Voice samples and rendered creative work stay in the workstation.
