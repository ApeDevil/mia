# Start or restore a project

A public clone contains Mia software, original procedural definitions for on-demand audition, and VSCO metadata. Project scores, recorded audio, native sessions and masters are retained privately. The VSCO sample files can be acquired from their pinned upstream sources using the manifest and checked by SHA-256.

- Create a draft through Projects or `./music project create --id MP-003 --title "New study" --kind soundscape`.
- To restore authorized local work, copy the entire project folder from a private backup into the active workspace's `Projects/` (`mia workspace` shows it; never the application checkout), including `Composition/project.json` and referenced project-local Assets. Restore any privately retained shared variants and experiment manifests from that same authorized backup. Keep the original stable IDs.
- After environment setup, run the asset restorer with `mia shell /opt/mia/venv/bin/python -m tools.restore_samples` (run from `.studio`; it downloads, so it needs a container with network access: use `mia shell` while Mia is running, or set `MIA_CONTAINER_NETWORK=host`) if the project needs the Shared VSCO samples. Validate the project with `./music validate ID` and render to a fresh `--run` directory.
- Preserve native Ardour sessions and historical artifacts. Render verification and ownership of a local copy confer no distribution approval. Keep restored material out of Git unless specifically cleared for public distribution.
