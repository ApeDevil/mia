# Goal Driver

This repository takes part in Goal Driver. Before acting on any GitHub issue, load the `goal-driver` skill and follow it exactly.

## This repository

- Verification: inside the Mia container in the cloud session, `python3 .studio/tools/launcher.py test -ra --junitxml=.cache/ci/all.xml` (`mia test`), then `python3 .studio/tests/suite_gates.py .studio/.cache/ci/all.xml`. Report both results on the pull request. GitHub runs no check on its own; `.github/workflows/validate.yml` runs only when started by hand.
- Direct commits: Not allowed. Every change uses a pull request.
- Merge: Claude may squash-merge a pull request when the cloud verification passed on its head commit and any checks GitHub shows are green.
- Deploy: Nothing deploys from this repository.
- Protected paths: listed in `.github/goal-driver-protected-paths`. A change to any of them needs a pull request with the human's `authorized` label.
