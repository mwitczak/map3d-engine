import { parentPort } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import { initialize } from '../../sdk/index.js';

await initialize(readFileSync(new URL('../../sdk/wasm/map3d_engine_bg.wasm', import.meta.url)));
globalThis.self = { postMessage: (data, buffers) => parentPort.postMessage(data, buffers) };
await import('../../examples/buildings/worker.js');
parentPort.on('message', data => self.onmessage({ data }));
