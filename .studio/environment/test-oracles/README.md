# Test-only oracles

`mir_eval` is an independent reference implementation used only to cross-check Mia's own evaluation arithmetic in `tests/test_oracles.py`. It is pinned by hash in `requirements.txt` and installed into `/opt/mia/test-oracles` in the image, beside and never inside Mia's environment; only `mia test` puts it on `PYTHONPATH`. Mia's runtime, startup and CPU production path never import it, and the tests skip where it is absent.

| Package | Version | Licence | Used for |
|---|---|---|---|
| mir_eval | 0.8.2 | MIT | Onset precision and recall (`mir_eval.onset`), MIREX key scoring (`mir_eval.key`) |

`music21` and `partitura` are optional research oracles only. Install them in a separate research environment when needed, never in Mia's environment or during startup, and do not redistribute their bundled corpora without separate rights qualification.
