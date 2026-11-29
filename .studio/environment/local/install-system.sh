#!/usr/bin/env bash
# Optional normal Ubuntu installation. No upgrades, removals or unrelated changes.
set -euo pipefail
sudo apt-get install --no-install-recommends ardour audacity ffmpeg rubberband-cli faust git git-lfs libsndfile1 cmake g++ ninja-build
