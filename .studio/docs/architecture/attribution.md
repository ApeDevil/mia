# Attribution

Mia records work first and settles credits later. Credits come from three sources: an optional Creator Profile, project defaults with per-item exceptions, and the explicit data of each registered asset. Mia resolves these sources into credits whenever they are read. Only a person's confirmation stores a credit. Attribution never changes the score, a render, an analysis, an asset record or its rights.

## Sources

| Source | Location | Scope |
|---|---|---|
| Creator Profile | `creator-profile.json` in the machine state folder (`mia.creator-profile/1`) | Private to this machine and reused by every project. It is never copied into a project except through a confirmation, and it is not part of a workspace export. |
| Project attribution | `Projects/<project>/Attribution/attribution.json` (`mia.attribution/1`) | Lives beside Composition and travels with the project. It holds `defaults`, per-asset exceptions (`items`), the subjects the person marked as external material (`external`, optional and empty when absent), the append-only `confirmations` and the append-only output records (`outputs`, optional and empty when absent). |
| Asset data | The project's audio registry (recordings, derived samples, sampled Instrument bundles), the generated graph bundles of its Instruments and the Shared samples its Instruments play | Immutable. `rights.creator`, a Shared sample's `creator` and any `credits` fields of the record are explicit asset data. |

Each source can state the same roles: `creator`, `composer`, `performer`, `producer`, `material_description` and `language`. Both files are optional and each has its own revision for optimistic concurrency. A missing file reads as revision 0 with no values. Reading never creates a file.

## Resolution

The project itself is one subject. Every project-owned recording, `audio-recipe` sample and `recorded-sampler` bundle is another, and so is every other asset the score plays through an Instrument or an Audio Clip: generated `graph-instrument` and `graph-sound` bundles and Shared samples. Mia resolves each role of each subject in this order:

1. The latest confirmation for that subject and role (status `confirmed`).
2. Explicit asset data (origin `asset`). This data always wins over defaults and exceptions. An exception that would contradict it is refused.
3. A per-item exception in the project file (origin `item`).
4. The project default (origin `project`), then the Creator Profile (origin `profile`). These two apply only to the project and to the person's own material (`own`): audio whose material is `original`, and a graph bundle whose Sound Graph or Sound Object belongs to this project, unless the person marked it as external material (`marked_external`). Defaults never claim imported, external, Shared or mixed material.

Each subject states its `material` along its whole lineage:

| Material | Meaning | Defaults apply |
|---|---|---|
| `original` | Every record from the asset back to its recording declares method `original`. | yes |
| `external` | Imported or external material: a method other than `original` throughout, or a Shared sample. | no |
| `mixed` | The lineage combines original and external records. | no |
| `generated` | A graph bundle rendered or compiled from a Sound Graph; procedural, with no recorded audio. | only for a graph of this project |
| `undeclared` | A record without a rights declaration or with a broken lineage. | no |

The project subject is always the person's own arrangement; its material is `mixed` while the score plays anything that is not their own, and those subjects keep their own credits. So an edit that layers original parts over a library sample never makes the sample self-authored.

Steps 2 to 4 give a `suggested` credit. A role that none of the sources resolves is `unresolved`. Each item also reports the current `suggestion` beneath any confirmation, and `differs` is true when the confirmed value and the current suggestion disagree. A changed profile or default changes suggestions only. Confirmed credits stay exactly as stored.

## Confirmation

`credits_confirm` appends a confirmation record. The record holds the value, its origin, the time and an attested decision in the same format as Proposal decisions. A confirmation of the project subject also records the composition revision. A confirmation of an asset subject also records the asset checksum. Confirmation has these rules:

- Only a person can confirm, through the browser or the CLI. An agent cannot, and `human_confirmed` must be true.
- The value must equal the item's current suggestion. A stale value is refused and the item must be reloaded. An unresolved item cannot be confirmed until a source gives it a value.
- Confirming a new value appends a record. Earlier confirmations stay in the history and are never rewritten.
- A confirmation whose subject is no longer registered is listed as `historical`.

## Review

Review shows the credits of the material one render actually used (`output_credits`): the project and every registered asset whose exact bytes the render recorded among its sources, whether or not the current score still plays it. Without a render it shows what the current score plays. Each subject is in one group: `unresolved` when no source resolves a credit, `inherited` while a suggested credit is not yet confirmed, and `confirmed` when every resolved credit was confirmed by a person. Pending credits never block a private preview or render; only a rights record that does not permit use does, when the render reads it.

A selection of Audio Clips, tracks and assets is edited together with `credit_exceptions_edit`. A clip names the asset it plays and a track names the assets of its Audio Clips and its Instrument, so repeated uses of one asset are one subject edited once. The actions are:

- `external` marks the material as not the person's own, so defaults stop applying; the asset record, its `material`, lineage and permissions stay as recorded.
- `attribute` sets per-item credits. A role the asset states itself is kept and reported as `kept`; the other roles of the same selection apply.
- `revert` clears the per-item credits and the mark, so the applicable defaults apply again. Explicit asset data and confirmations are never reverted.

Each call is one attribution revision and reports every subject's outcome. With `preview` it describes the same outcome and writes nothing; Studio previews every change before Apply, and Cancel writes nothing.

## Final credits for an output

`output_finalize` summarizes one render for its intended output: `private` (listening and renders on this machine), `master` (a human-accepted master) or `export` (a copy that leaves the workspace). It lists:

- the applicable original contributions: the project and the person's own material the render used, each with its asset checksum and the credits that resolve for it now;
- the contributors those credits name, with their roles;
- the exceptions: material that is not the person's own, with the credits its sources state and its permissions. Their credits are never confirmed on the person's behalf;
- only what is still outstanding for the intended output (`requirements`), and what refuses it (`blockers`).

Each contribution is `confirmed` for this render, `reused` from an earlier output whose material and credits are identical, `outstanding` until a person confirms it, or `uncredited` while no source resolves a credit. A private output requires nothing, so pending credits never block it. A master or an export requires every applicable original to be credited and confirmed or reused. Every output is refused by a record that does not permit use. An export is also refused by any used source whose permissions are unresolved or do not permit redistribution. Credits cannot clear a blocker: attribution operations never change permissions, and consent, ownership and redistribution are never inferred.

`output_credits_confirm` is the one explicit confirmation. A person confirms in the browser or the CLI, against the attribution revision and the `fingerprint` of the summary they reviewed; a changed summary is refused. In one attribution revision it appends a confirmation for every suggested credit of the applicable originals and an output record in the optional `outputs` list: the render run and manifest checksum, the project revision, the intent, each applicable original's checksum and confirmed credits, the exceptions and the attested decision. It needs a render and at least one resolved credit, and it is refused while the intended output has a blocker.

A later render of unchanged material reuses that record and asks nothing again. Material that changed is new material: a replaced take or sample is `outstanding` while the rest stays `reused`. A credit confirmation that records other bytes than an asset's record holds no longer applies; it stays in the history. A master promotion keeps all of its own checks, is refused by a record that does not permit use, and records the output's fingerprint, its matching output confirmation and any outstanding requirement in its acceptance record. Promotion never requires or grants a credit, and neither authorizes release.

## Provenance and permissions

Each asset subject carries its provenance as recorded: source, acquisition date (the recording date where known), method and attribution text. It also carries the lineage of source assets, the transformations along that lineage (recipe steps), and current references from Audio Clips and Instruments. When a score edit removes a placement, the reference disappears, while the asset, its lineage and its confirmed credits remain. A generated bundle names its Sound Graph or Sound Object and its owner (method `generated`); a Shared sample names its source, acquisition date, parents and attribution text (method `external`). Generated bundles and Shared samples are subjects only while the score plays them; once no Instrument or Audio Clip does, their confirmed credits are listed as `historical`, as stored.

`permissions` reports the license, the clearance and every permission the rights record does not grant (`no-commercial`, `no-redistribute`, and so on). A record without a complete, attested rights declaration is `unresolved`. A Shared sample's permissions come from its `commercial_use` and `modification` flags and are recorded only with clearance `verified-license`. A generated bundle's distribution terms are a human decision, so its permissions stay `unresolved`. A microphone take kept in one action has such a record: review status `deferred`, no creator, method `original` or `external`, and no license, rights or commercial and redistribution permission claimed. Defaults suggest credits only for its `original` takes. Attribution operations cannot change permissions, so an unresolved permission cannot be cleared through credits.

## Operations

| Operation | Effect | Purpose |
|---|---|---|
| `creator_profile_inspect` | read | Read the profile. |
| `creator_profile_edit` | attribution | Set or clear profile values. Takes the profile revision. |
| `credits_inspect` | read | Resolve every subject's credits, provenance and permissions. |
| `credit_settings_edit` | attribution | Set or clear project defaults and per-subject exceptions. Takes the attribution revision. |
| `credits_confirm` | attribution | Append a person's confirmation of current values. Takes the attribution revision. |
| `output_credits` | read | Group the credits of the material one render used. |
| `credit_exceptions_edit` | attribution | Mark, attribute or revert a selection of clips, tracks and assets, or preview that. Takes the attribution revision. |
| `output_finalize` | read | Summarize a render's original contributions, contributors and exceptions with what its intended output still requires. |
| `output_credits_confirm` | attribution | Confirm every applicable original credit of a render once. Takes the attribution revision and the summary's fingerprint. |

MP-001 and MP-002 are read-only.

Placement follows [issue #196](https://github.com/ApeDevil/mia/issues/196): every way of adding material extends the song to the same bar end in one revision ([creative workspace](creative-workspace.md)). Review of exceptions follows [issue #197](https://github.com/ApeDevil/mia/issues/197); final confirmation for a rendered output follows [issue #198](https://github.com/ApeDevil/mia/issues/198), the last piece of program [#193](https://github.com/ApeDevil/mia/issues/193).
