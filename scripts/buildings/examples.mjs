// Resolve the uninstalled public example imports in Node fixture runs only.
// The browser trial separately loads the archives from its own consumer.
import { registerHooks } from 'node:module';

const modules = new Map(['engine', 'kit', 'city', 'osm', 'buildings-pl'].map(name =>
  ['@map3d/' + name, new URL('../../' + (name === 'engine' ? 'sdk' : name) + '/index.js', import.meta.url).href]));
registerHooks({ resolve: (name, context, next) => modules.has(name)
  ? { shortCircuit: true, url: modules.get(name) } : next(name, context) });
