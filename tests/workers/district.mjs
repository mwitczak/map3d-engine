import { parentPort } from 'node:worker_threads';
import '../support/wasm.mjs';

globalThis.self = { postMessage: (data, buffers) => parentPort.postMessage(data, buffers) };
await import('../../examples/buildings/worker.js');
parentPort.on('message', data => self.onmessage({ data }));
