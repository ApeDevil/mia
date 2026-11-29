#!/usr/bin/env bash
# Unprivileged alternative tested on Ubuntu 26.04. Uses configured official apt indices.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")/../.."
mkdir -p reports/environment .local/debs .local/root
apt-get --print-uris --yes --no-install-recommends install ardour audacity ffmpeg rubberband-cli faust fluidsynth xvfb cmake g++ ninja-build libsndfile1-dev cpp-15-x86-64-linux-gnu > reports/environment/apt-plan.txt
python3 -m tools.fetch_ubuntu
