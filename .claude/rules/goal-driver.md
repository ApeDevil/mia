# Goal Driver

This repository takes part in Goal Driver. Before acting on any GitHub issue, load the `goal-driver` skill and follow it exactly.

## This repository

- Verification: `python3 .studio/tools/launcher.py test` (`mia test`) inside the Mia container, and the hosted `cpu` check from `.github/workflows/validate.yml` on the pull request.
- Direct commits: Not allowed. Every change uses a pull request.
- Merge: Claude may squash-merge a pull request when all of its checks are green.
- Deploy: Nothing deploys from this repository.
- Protected paths: listed in `.github/goal-driver-protected-paths`. A change to any of them needs a pull request with the human's `authorized` label.
