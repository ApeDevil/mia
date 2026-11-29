# Production workflow

1. Read source score and notes, preserve a revision before creative changes.
2. Validate references, source assets and rights; compile MIDI for symbolic inspection.
3. Render a representative passage and compare musically motivated alternatives.
4. Render all tracks and inspect levels, non-silence, spectrum, timeline and phrase activity.
5. Refine notes, orchestration, expression and gain in authoritative JSON, then bump revision.
6. Render, analyze, audit, repeat representative trials and generate the review page.
7. Export a fresh Ardour projection; never overwrite human edits. Native MIDI is delivered separately.
8. Retain a checksummed local reference bundle. Human listening precedes any release decision.

Stereo stem processing order: instrument → highpass → lowpass → reverb → fader → stereo balance → expression → tiny terminal edge guard. Tracks sum into classical/electronic groups → DawDreamer master bus → headroom gain. The unmastered file is saved here. Pedalboard compression and FFmpeg loudness control then create the reference master. Track stems omit global headroom and mastering; grouped bus stems include headroom. Do not claim master reconstruction from stems.

Source changes invalidate old derived evidence. The render manifest identifies the source snapshot actually used. Export requires matching inputs; rerun render if the source score/instruments changed. Audio reports are supporting evidence, not automated artistic approval.
