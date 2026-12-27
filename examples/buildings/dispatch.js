// One worker per open, immutable district. Entries for ordinary cells change
// only when the release changes. Overview membership depends on the frustum.
export function dispatch(scene, worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })) {
  const pending = new Map(), owners = new Set(), sent = new WeakMap();
  let next = 0, count = 0, failure;

  function close(reason = new DOMException('District closed', 'AbortError')) {
    failure = reason;
    worker.terminate();
    for (const { reject } of pending.values()) reject(reason);
    pending.clear();
  }

  worker.onerror = event => close(new Error(event.message));
  worker.onmessageerror = () => close(new Error('Invalid building worker message'));
  worker.onmessage = ({ data: { number, error, result } }) => {
    const reply = pending.get(number);
    if (!reply) return;
    pending.delete(number);
    if (error) reply.reject(new Error(error));
    else reply.resolve(result);
  };
  worker.postMessage({ scene, engine: import.meta.resolve('@map3d/engine'), city: import.meta.resolve('@map3d/city') });

  function build({ entries, neighbours, ...job }) {
    if (failure) return Promise.reject(failure);
    const number = ++next;
    const owner = job.overview ? null : job.id + '/' + Boolean(job.lightBounds);
    // A flight often changes just one edge of an owner. Reuse each immutable
    // entry already sent on this worker port, including the street-level set.
    const geometry = owner && owners.has(owner) ? undefined : {
      entries: entries.map(entry => sent.get(entry) ?? entry), neighbours,
    };
    worker.postMessage({ number, job, owner, geometry });
    // Advance only after a successful structured clone. The port is FIFO.
    if (geometry) for (const entry of geometry.entries) {
      if (typeof entry !== 'number') sent.set(entry, count++);
    }
    if (owner) owners.add(owner);
    return new Promise((resolve, reject) => pending.set(number, { resolve, reject }));
  }
  return { build, close };
}
