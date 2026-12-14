# sfizz host

Mia renders SFZ Instruments with sfizz 1.2.3, built from the pinned source in the image's `natives` stage. Since #124 (roadmap piece R4 of program #71) the calls into sfizz's C API are made by Mia's Rust core, `mia_core.sfizz_render` (`.studio/engine/crates/mia-core/src/sfizz.rs`), instead of Python's ctypes. The ctypes adapter stays in [tools/sfizz.py](../../tools/sfizz.py) as the reference the host is compared with and as the path where the host is absent. Surge XT and pedalboard stay behind Python.

## Same library, same calls

The host opens the library that `tools.sfizz.library_path()` names, the same file whose SHA-256 is already part of every sfizz realization identity. It makes the ctypes adapter's call sequence:

1. create a synth, enable freewheeling, set the sample rate (as C `float`) and 512-frame blocks;
2. load the SFZ text, with the offline `<control> hint_ram_based=1` appended, under its resolved path;
3. for each 512-frame block, send every event inside it with its delay from the block start (note-off, note-on, or high-definition note-on with the velocity divided by 127 in Python and converted to C `float`), render the block into two reused channel buffers and copy it out; the last block is partial;
4. free the synth, also on error.

Python still builds and orders the events (keyswitch press and release, note-offs before note-ons at one frame), so their order cannot differ. With the same library and the same calls, the PCM is **bit-identical**. The host only moves the per-event and per-block loop out of Python.

The library is opened with `dlopen` at run time, not linked when the crate is built. Three things follow from that. The `engine` stage and the Containerfile need no change. The fallback setup builds the same `mia_core` wheel and keeps working with or without sfizz. A missing library is an error at render time, not a build failure.

## Switch and check mode

`MIA_NATIVE_SFIZZ` selects the host. The launcher passes it into container commands.

- `auto` (default): the Rust host when `mia_core` carries `sfizz_render`, otherwise ctypes.
- `on`: the Rust host, or an error if it is missing.
- `off`: ctypes only.
- `check`: render with both and refuse any difference, naming the first differing channel and frame.

The test suite runs in `check` mode whenever the host is installed (`tests/conftest.py`). Every sfizz render in `mia test` and hosted CI is therefore a differential gate against the ctypes adapter, as `MIA_NATIVE_FAUST` is for Faust.

## Stage identity

A realization the host renders carries `sfizz_host` in its request: the host's own identity (`mia_core.SFIZZ_HOST`, changed whenever the call sequence changes), the module version and whether check mode ran (owner decision D2: a ported stage gets a new identity, and PCM equality is the gate). Renders through ctypes keep their historical request. Switching hosts therefore renders sfizz Tracks once more.

## Measured

In the cloud container (4 vCPU), a 4000-note part of 260 s on the test bank took 2.60 s through ctypes and 2.69 s through the host, with identical PCM. sfizz's own synthesis dominates; the ctypes overhead per event and block was already small. The piece moves the engine call into the Rust core for later Rust render stages; it does not make sfizz renders faster today.

## Tests

- `cargo test` in the engine stage: a missing library is an error, NUL in the text is refused. With `MIA_SFIZZ_LIBRARY` set, a generated sine also renders.
- [tests/test_sfizz_host.py](../../tests/test_sfizz_host.py) checks these cases bit for bit against ctypes:
  - every event kind (keyswitches, high-definition velocity, velocity layers, sfizz's oscillator and filters, negative and positive performance offsets);
  - events on block boundaries, partial last blocks, empty and zero-length renders, and a 4000-note part.
  
  It also covers check-mode refusal, errors, the switch, and the new realization identity.
- Every other sfizz render in the suite runs in check mode (performance lanes, keyswitches, equal-key overlap, graph samplers, live Instruments). The legacy-equivalence fixture has no sfizz Instrument, so its goldens are unchanged by construction.
