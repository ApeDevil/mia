# Migrating a legacy combined checkout to a separate workspace

A checkout that still holds `Projects`, `Masters` and the artist's own `Shared` material runs in the **legacy-combined** layout ([ADR 015](../decisions/015-application-workspace-separation.md)). It keeps working after a software update. This page is the reversible procedure that turns it into an application checkout plus a separate artist workspace. It is copy-first: nothing is moved or deleted, the old checkout stays intact until the owner retires it, and rollback is a single settings line. Run it only with the owner's explicit approval for the specific machine.

Names below: `APP` is the existing checkout (it stays the application), `WS` the new workspace (a sibling such as `APP/../mia-workspace` is recommended), `STATE` the machine state folder (`${XDG_STATE_HOME:-~/.local/state}/mia`), `BACKUP` a dated backup folder outside all three.

## 0. Preconditions

* `mia stop`; no Mia container of this checkout is running (`mia status`).
* Free space: at least the size of `APP/Projects` + `APP/Masters` + the custom part of `APP/Shared` on the `WS` filesystem (copy, not move), plus the same again for `BACKUP` if the backup is a copy (`du -sh APP/Projects APP/Masters APP/Shared`, `df -h`). `APP/.studio/.cache` is disposable and need not be copied.
* A current backup of the checkout, including its Git history and ignored files, with a checksum inventory (`find APP -type f ! -path '*/.studio/.cache/*' -print0 | sort -z | xargs -0 sha256sum > BACKUP/inventory-before.sha256`).

## 1. Inventory and classification (read-only)

* Projects: every `APP/Projects/*` folder, including History, Assets, Renders, Sessions, retained takes and recordings.
* Masters: `APP/Masters/*` (relative symlinks into project History) and `APP/Masters/.gitkeep`.
* Shared: the Factory part is exactly the tracked files (`git -C APP ls-files Shared`); everything else is custom (`Sounds/Experiments`, `Sounds/variant-*.json`, the artist's own files). `Shared/Samples` restored from the Factory registry (`Shared/assets.json`) is Factory installation data: it stays in `APP/Shared/Samples`, because the Factory SFZ instruments find their samples relative to themselves. Samples registered only by the artist are custom.
* Settings: `APP/.studio/state/container.env` (port, models, network), `APP/.studio/state/source.json` (application source record; stays), `APP/.studio/state/ardour` (preferences).
* Tracked creative files: `python3 APP/.studio/tools/source_audit.py --show-paths` (local only).

## 2. Copy and verify

1. `mia workspace init WS` (creates the marker, `Projects`, `Shared`, `Masters`, and records `MIA_WORKSPACE=WS` in `STATE/mia.env`). To stage without switching yet, set it back afterwards (step 4) or run with `MIA_WORKSPACE` only in a test shell.
2. Copy with symlinks, permissions and timestamps preserved: `cp -a APP/Projects/. WS/Projects/`, `cp -a APP/Masters/. WS/Masters/` (the projections are relative symlinks into `Projects/*/History` and keep resolving), and the custom Shared files into `WS/Shared/` at the same relative paths. Copying an identical Factory file as well is harmless (identical layers are one resource) but unnecessary.
3. Verify: a checksum inventory of the copied files equals the source inventory for the same relative paths; `find WS -xtype l` reports no broken symlinks; `mia master list` (after step 4) shows every accepted master `intact`.
4. Settings: copy the non-path settings (`MIA_PORT`, `MIA_CONTAINER_NETWORK`, `MIA_DIFFSINGER_BANK`, `MIA_PIPER_MODELS`, `MIA_MEMORY`, `MIA_CPUS`) from `APP/.studio/state/container.env` into `STATE/mia.env` beside `MIA_WORKSPACE`. Models stay where they are and stay read-only. Ardour preferences may be copied to `STATE/state/ardour`.

## 3. Qualify before cutover

* `mia info` reports `layout: separate`, the workspace `WS`, the state folder `STATE`; `mia doctor` has no problem.
* Project discovery lists the same IDs as before; open, edit (on a disposable copy or with an undo), render a disposable `--run` and compare decoded PCM with a retained render of the same revision and inputs; Review and History are readable; `git -C APP status --porcelain` stays unchanged after creative operations.
* Ardour sessions under `Projects/*/Sessions/Ardour` reference their audio relatively; open one exported session (`mia ardour`) or report any session that holds an absolute path for explicit repair.

## 4. Cutover and rollback

* Cutover is the `MIA_WORKSPACE` line in `STATE/mia.env`, then `mia restart`. The old creative folders in `APP` remain untouched; while `MIA_WORKSPACE` is set they are no longer used.
* Rollback: remove the `MIA_WORKSPACE` line (or the whole `STATE/mia.env`) and `mia restart`; the checkout is detected as legacy-combined again and uses its original folders, settings and caches. Work done in `WS` after cutover must then be copied back deliberately.
* Retiring the old folders (`APP/Projects`, `APP/Masters`, custom `APP/Shared`) is a separate owner decision after a period of use and a verified backup. Never delete them as part of the migration. Private Git history in `APP` is preserved as it is; nothing here rewrites history.

## Tracked creative files in the public history

If the audit finds creative files tracked in the application repository, keep a verified copy first (they are part of the migration copy above), then remove them from the current tree only (`git rm --cached`), and only after owner review. Before pulling a commit that removes them on another machine, copy that machine's files out, because Git deletes a tracked file it removes. Removal from the current tree does not erase earlier public commits; rewriting published history is a separate decision.
