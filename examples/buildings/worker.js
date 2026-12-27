let builder;
const owners = new Map();
const received = [];

function resolve(entry) {
  if (typeof entry === 'number') return received[entry];
  received.push(entry);
  return entry;
}

async function open({ scene, engine, city }) {
  // Document import maps do not propagate to module workers.
  const [{ createBuildingBuilder }, { Buildings }] = await Promise.all([import(engine), import(city)]);
  return createBuildingBuilder({ scene, Buildings });
}

self.onmessage = async ({ data }) => {
  if (data.scene) {
    builder = open(data);
    return;
  }
  const { number, job, owner, geometry } = data;
  try {
    // Resolve in message order, before waiting for WASM initialization.
    if (geometry) geometry.entries = geometry.entries.map(resolve);
    if (geometry && owner) owners.set(owner, geometry);
    const result = (await builder).build({ ...job, ...(geometry ?? owners.get(owner)) });
    self.postMessage({ number, result }, [result.packed]);
  } catch (error) {
    self.postMessage({ number, error: String(error) });
  }
};
