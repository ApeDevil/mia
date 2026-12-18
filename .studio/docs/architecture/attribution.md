# Attribution

Mia records work first and settles credits later. Credits come from three sources: an optional Creator Profile, project defaults with per-item exceptions, and the explicit data of each registered audio asset. Mia resolves these sources into credits whenever they are read. Only a person's confirmation stores a credit. Attribution never changes the score, a render, an analysis, an asset record or its rights.

## Sources

| Source | Location | Scope |
|---|---|---|
| Creator Profile | `creator-profile.json` in the machine state folder (`mia.creator-profile/1`) | Private to this machine and reused by every project. It is never copied into a project except through a confirmation, and it is not part of a workspace export. |
| Project attribution | `Projects/<project>/Attribution/attribution.json` (`mia.attribution/1`) | Lives beside Composition and travels with the project. It holds `defaults`, per-asset exceptions (`items`) and the append-only `confirmations`. |
| Asset data | The project's audio registry (recordings, derived samples, sampled Instrument bundles) | Immutable. `rights.creator` and any `credits` fields of the record are explicit asset data. |

Each source can state the same roles: `creator`, `composer`, `performer`, `producer`, `material_description` and `language`. Both files are optional and each has its own revision for optimistic concurrency. A missing file reads as revision 0 with no values. Reading never creates a file.

## Resolution

The project itself is one subject. Every project-owned recording, `audio-recipe` sample and `recorded-sampler` bundle is another. Mia resolves each role of each subject in this order:

1. The latest confirmation for that subject and role (status `confirmed`).
2. Explicit asset data (origin `asset`). This data always wins over defaults and exceptions. An exception that would contradict it is refused.
3. A per-item exception in the project file (origin `item`).
4. The project default (origin `project`), then the Creator Profile (origin `profile`). These two apply only to the project and to the person's own material, that is, assets whose rights record method `original`. Defaults never claim imported or external material.

Steps 2 to 4 give a `suggested` credit. A role that none of the sources resolves is `unresolved`. Each item also reports the current `suggestion` beneath any confirmation, and `differs` is true when the confirmed value and the current suggestion disagree. A changed profile or default changes suggestions only. Confirmed credits stay exactly as stored.

## Confirmation

`credits_confirm` appends a confirmation record. The record holds the value, its origin, the time and an attested decision in the same format as Proposal decisions. A confirmation of the project subject also records the composition revision. A confirmation of an asset subject also records the asset checksum. Confirmation has these rules:

- Only a person can confirm, through the browser or the CLI. An agent cannot, and `human_confirmed` must be true.
- The value must equal the item's current suggestion. A stale value is refused and the item must be reloaded. An unresolved item cannot be confirmed until a source gives it a value.
- Confirming a new value appends a record. Earlier confirmations stay in the history and are never rewritten.
- A confirmation whose subject is no longer registered is listed as `historical`.

## Provenance and permissions

Each asset subject carries its provenance as recorded: source, acquisition date (the recording date where known), method and attribution text. It also carries the lineage of source assets, the transformations along that lineage (recipe steps), and current references from Audio Clips and Instruments. When a score edit removes a placement, the reference disappears, while the asset, its lineage and its confirmed credits remain.

`permissions` reports the license, the clearance and every permission the rights record does not grant (`no-commercial`, `no-redistribute`, and so on). A record without a complete, attested rights declaration is `unresolved`. A microphone take kept in one action has such a record: review status `deferred`, no creator, method `original` or `external`, and no license, rights or commercial and redistribution permission claimed. Defaults suggest credits only for its `original` takes. Attribution operations cannot change permissions, so an unresolved permission cannot be cleared through credits.

## Operations

| Operation | Effect | Purpose |
|---|---|---|
| `creator_profile_inspect` | read | Read the profile. |
| `creator_profile_edit` | attribution | Set or clear profile values. Takes the profile revision. |
| `credits_inspect` | read | Resolve every subject's credits, provenance and permissions. |
| `credit_settings_edit` | attribution | Set or clear project defaults and per-asset exceptions. Takes the attribution revision. |
| `credits_confirm` | attribution | Append a person's confirmation of current values. Takes the attribution revision. |

MP-001 and MP-002 are read-only.

Placement, review of exceptions and final confirmation for a rendered output are covered by later pieces of program [#193](https://github.com/ApeDevil/mia/issues/193).
