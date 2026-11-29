# Mia development status

The accepted **0.1.0-alpha** application baseline is public on [ApeDevil/mia](https://github.com/ApeDevil/mia), at `e673830b398671d527b4970e56c999c3efac7a53` and the annotated tag [v0.1.0-alpha](https://github.com/ApeDevil/mia/tree/v0.1.0-alpha). A new GitHub clone passed all 33 baseline tests with a frozen Python environment provisioned from local caches. The clone launched the loopback UI, characterized 44 procedural sounds and generated a Faust preview. It starts with no musical projects and no accepted masters.

The public history contains tooling, original procedural definitions and asset acquisition metadata. The private workspace retains both reference productions, recordings, sessions and migration evidence. The earlier 29-test migration, exact decoded MP-001 comparisons and Ardour session check were private workstation validations. See the [historical foundation record](FOUNDATION-HISTORY.md) and [architecture](../architecture/mia.md). Hosted-cloud execution and hardware audio in a clean checkout remain unverified.

The **0.1.1-alpha** hardening branch is ready for local review. Studio and the CLI support explicit chromatic root keys and fine tuning or native-speed playback. Existing sampler definitions continue to render through their original SFZ mappings. A CPU-only GitHub Actions workflow is defined. Its public-checkout steps passed locally with cached dependencies, while GitHub-hosted execution remains pending.

Local evidence: **52 tests passed** with the native sfizz library. A source-only checkout independently passed **49 tests**, with the three sfizz playback tests explicitly skipped. The browser created a temporary draft and saved both sampler modes. Read-only checks validated MP-001 and MP-002 against the updated schema and render sources, confirmed the protected release bundle and original media hashes, and confirmed that Masters is empty.

Next: run the first hosted CI check after branch-publication approval. The optional 8–15 second procedural engineering fixture was deferred. Clip editing and undo remain outside this milestone.
