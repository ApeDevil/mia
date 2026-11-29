# Artifact retention

Git stores software, lockfiles, schema, original project JSON/DSP/SFZ, provenance, notes and compact reports. Large samples, runtimes, intermediate renders and sessions are ignored. Git LFS is available but no remote or LFS upload is configured. Do not add binary globs to LFS until storage and backup policy are chosen.

`Projects/MP-001-Echoes-of-Tomorrow/History/MP-001-reference-r3/` is a retained LOCAL reference delivery, not an approved public release. Its manifest records exact file hashes. It contains listening files, unmastered mix, stems, MIDI, portable Ardour session, authoritative score/instrument sources and reports. The bundle includes the complete adopted CC0 sample set as well as its frozen historical `library/assets.json`; setup locks support reacquisition of runtimes and plugins. Runtime binaries and Python environments are not bundled.

Do not delete or overwrite retained references when rerendering. Renders are scratch; the retained bundle is deliberate local storage but is NOT an off-machine backup. No external backup or publication was authorized. Prior to future cleanup, verify the bundle hashes and obtain an explicit destination for a redundant copy.

Accepted masters follow the canonical History plus relative Masters projection contract in [workspace architecture](../architecture/workspace.md). Migration-Baseline keeps old evidence; Foundation/Scripts are historical and must not be rerun against the current layout.
