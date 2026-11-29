#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")/.."
export PATH="$PWD/.local/root/usr/bin:$PATH"
export LD_LIBRARY_PATH="$PWD/.local/root/usr/lib/x86_64-linux-gnu:${LD_LIBRARY_PATH:-}"
args=()
if [[ -d .local/root/usr/include/c++/15 ]]; then
 args+=("-DCMAKE_CXX_FLAGS=-I$PWD/.local/root/usr/include/c++/15 -I$PWD/.local/root/usr/include/x86_64-linux-gnu/c++/15")
 args+=("-DCMAKE_EXE_LINKER_FLAGS=-L$PWD/.local/root/usr/lib/gcc/x86_64-linux-gnu/15" "-DCMAKE_SHARED_LINKER_FLAGS=-L$PWD/.local/root/usr/lib/gcc/x86_64-linux-gnu/15")
fi
cmake -S .local/sfizz-1.2.3 -B .local/sfizz-build -G Ninja -DCMAKE_POLICY_VERSION_MINIMUM=3.5 -DSFIZZ_JACK=OFF -DSFIZZ_RENDER=OFF -DENABLE_LTO=OFF -DCMAKE_BUILD_TYPE=Release "${args[@]}"
cmake --build .local/sfizz-build -j "${STUDIO_BUILD_JOBS:-2}"
