import { parentPort, workerData } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import { initialize, createBuildingBuilder } from '../../sdk/index.js';
import { Buildings } from '../../city/index.js';

await initialize(readFileSync(new URL('../../sdk/wasm/map3d_engine_bg.wasm', import.meta.url)));
const builder = await createBuildingBuilder({ scene: workerData, Buildings });
parentPort.on('message', job => {
  const result = builder.build(job);
  parentPort.postMessage(result, [result.packed]);
});
