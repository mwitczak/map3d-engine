import { readFileSync } from 'node:fs';
import * as sdk from '../../sdk/index.js';
export * from '../../sdk/index.js';
export { sdk };

export const wasm = readFileSync(new URL('../../sdk/wasm/map3d_engine_bg.wasm', import.meta.url));
await sdk.initialize(wasm);
