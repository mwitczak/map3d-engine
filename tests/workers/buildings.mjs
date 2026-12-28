import { parentPort, workerData } from 'node:worker_threads';
import { createBuildingBuilder } from '../support/wasm.mjs';
import { Buildings } from '../../city/index.js';

const builder = await createBuildingBuilder({ scene: workerData, Buildings });
parentPort.on('message', job => {
  const result = builder.build(job);
  parentPort.postMessage(result, [result.packed]);
});
