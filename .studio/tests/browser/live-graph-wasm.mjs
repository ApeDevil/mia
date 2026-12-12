// SPDX-License-Identifier: GPL-3.0-or-later
// The compiled live graph DSP (#92) for checks outside the Mia server. MIA_LIVE_GRAPH_WASM names the module; the
// default is this checkout's cargo build (`cargo build --release --target wasm32-unknown-unknown -p mia-core --lib` in
// .studio/engine). The image carries the same module as /opt/mia/engine/live-graph.wasm.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {liveEngine} from '../../mia-ui/live-graph-dsp.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const wasmPath = path.resolve(process.env.MIA_LIVE_GRAPH_WASM || path.join(here, '../../engine/target/wasm32-unknown-unknown/release/mia_core.wasm'));
export const wasmModule = () => new WebAssembly.Module(fs.readFileSync(wasmPath));
export const nodeEngine = () => liveEngine(wasmModule());
