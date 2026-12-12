# Rights, licenses and release policy

Our Python, shell and original DSP tooling is GPL-3.0-or-later (LICENSE). This is compatible in intent with the GPL DawDreamer/Pedalboard/Surge stack; preserve all bundled notices and perform a distribution-specific review before redistributing binaries. Installed dependency license metadata is recorded separately. Mia's Rust core (`mia_core`, GPL-3.0-or-later) statically links the Rust standard library and PyO3; the image carries their licence texts and those of every locked crate under `/opt/mia/engine/notices` ([Rust core](../architecture/rust-core.md#licences)). This is not a blanket license for dependencies.

Original score, recording and artistic assets do NOT inherit the software license. They remain unlicensed for external distribution, with rights reserved where applicable, pending the human's choice of rights holder and release terms. AI-assisted output does not establish a legal authorship claim by itself. Human contribution, composition rights, recording/producer rights, performance rights and distribution permissions must be considered separately.

Adopted third-party source samples: VSCO 2 Community Edition, CC0-1.0, pinned upstream commit. See VSCO-CC0.txt and Shared/assets.json. Courtesy credit to Versilian Studios / Sam Gossner and contributors is retained. SoundFonts were investigated: the pre-existing TimGM6mb has GPL-2 terms and mixed historical provenance, while FluidR3 has MIT packaging evidence; neither is used in MP-001. Choosing the explicitly CC0 library avoids applying software-license assumptions to samples.

Asset records contain ID, category, creator, URL, acquisition date, SHA-256, license, commercial/modification permissions, attribution, parent lineage and review status. For derivatives, retain parent IDs and transformation records. Original source definitions are hashed in the render manifest. Unknown provenance blocks release. CC BY requires credit; share-alike or other conditions require compatibility review. Permission to run a plugin does not automatically grant rights to every bundled patch/sample. Model code and model weights require separate reviews, as do personality and voice rights.

No automatic distribution. Audit explicitly leaves release_approved=false. Human listening, creative ownership/license selection and final release approval remain required.

## Optional voice resources

Review the [qualified voice profiles and output terms](voice-licensing.md). Record the exact installed revision, model and runtime checksums, upstream notices and required credits. A retained take carries its original renderer provenance. Optional weights and third-party voicebanks are acquired separately and stay outside the public source checkout.

Recorded audio keeps distinct declarations for its recording rights and underlying composition rights. Local import preserves the exact encoded source and rights evidence in the owning project. Each derived Sample inherits these declarations and retains a pinned lineage. Commercial use and distribution require independent clearance. Keep private recordings, derivatives, sample bundles and their registry outside the public source history. [Recorded audio ownership](../architecture/recorded-audio.md#ownership-and-identity)
