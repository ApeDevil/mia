# Test-only oracles

`mir_eval` is an independent reference implementation used only to cross-check Mia's own evaluation arithmetic in `tests/test_oracles.py`. It is pinned by hash in `requirements.txt`, installed explicitly with `install.sh` into the ignored `.studio/.local/test-oracles` directory (or `.studio/.cache/test-oracles` when `.local` is a link to another installation, or `MIA_ORACLE_TARGET`), and never imported by Mia's runtime, startup or CPU production path. The tests skip when it is absent, so Core and CI run without it.

| Package | Version | Licence | Used for |
|---|---|---|---|
| mir_eval | 0.8.2 | MIT | Onset precision and recall (`mir_eval.onset`), MIREX key scoring (`mir_eval.key`) |

`music21` and `partitura` are optional research oracles only. Install them in a separate research environment when needed, never in Mia's environment or during startup, and do not redistribute their bundled corpora without separate rights qualification.
