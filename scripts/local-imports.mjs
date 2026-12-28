import { registerHooks } from 'node:module';

export function localImports(...names) {
  const modules = new Map(names.map(name =>
    ['@map3d/' + name, new URL('../' + (name === 'engine' ? 'sdk' : name) + '/index.js', import.meta.url).href]));
  registerHooks({ resolve: (name, context, next) => modules.has(name)
    ? { shortCircuit: true, url: modules.get(name) } : next(name, context) });
}
