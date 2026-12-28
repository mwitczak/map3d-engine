export function age(stamp, now = Date.now()) {
  const minutes = Math.max(0, Math.floor((now - stamp) / 60000));
  if (!minutes) return 'just now';
  if (minutes < 60) return minutes + ' min ago';
  if (minutes < 1440) return Math.floor(minutes / 60) + ' h ago';
  return Math.floor(minutes / 1440) + ' d ago';
}

export function retryDelay(value, failures, now = Date.now()) {
  const delay = Math.min(300000, 15000 * 2 ** (failures - 1));
  const requested = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
  return Math.max(delay, requested || 0);
}

// The loader must return immediately if `reserve()` fails. Cancellation holds the slot until the job settles.
export class TileQueue {
  jobs = new Map();
  available = 0;
  failures = 0;

  constructor(run, changed) {
    this.run = run;
    this.changed = changed;
  }

  update(tiles, refresh = false) {
    const jobs = new Map();
    for (const tile of tiles) {
      const job = !refresh && this.jobs.get(tile.id);
      jobs.set(tile.id, job || { tile, refresh, waiting: refresh });
    }
    this.jobs = jobs;
    if (this.active && jobs.get(this.active.tile.id) !== this.active) this.active.controller.abort();
    this.settledAt = Date.now() + 350;
    this.schedule();
  }

  schedule() {
    clearTimeout(this.timer);
    this.changed();
    if (this.active) return;
    const pending = [...this.jobs.values()].filter(job => !job.done);
    const ready = !this.paused && Date.now() >= this.available;
    const job = ready ? pending[0] : pending.find(j => !j.waiting) ?? pending[0];
    if (!job || (job.waiting && this.paused)) return;
    const wait = Math.max(this.settledAt, job.waiting ? this.available : 0) - Date.now();
    this.timer = setTimeout(() => this.start(job), Math.max(0, Math.min(wait, 2147483647)));
  }

  async start(job) {
    const controller = new AbortController();
    job.controller = controller;
    job.waiting = false;
    this.active = job;
    let remote = false;
    const reserve = () => {
      job.waiting = this.paused || Date.now() < this.available;
      if (job.waiting) return false;
      this.available = Date.now() + 1200;
      remote = true;
      return true;
    };
    this.changed();
    try {
      await this.run(job.tile, controller.signal, job.refresh, reserve);
      if (job.waiting) return;
      job.done = true;
      if (remote) {
        this.failures = 0;
        this.busy = undefined;
      }
    } catch (error) {
      if (error.status === 429 || error.status === 504) {
        job.waiting = true;
        this.available = Date.now() + retryDelay(error.retryAfter, ++this.failures);
        this.busy = error.status;
        this.paused = this.failures >= 2;
      } else if (!controller.signal.aborted) {
        if (remote) this.busy = undefined;
        job.error = error.message || String(error);
        job.done = true;
      }
    } finally {
      this.active = undefined;
      this.schedule();
    }
  }

  refresh(tiles) {
    this.paused = false;
    this.update(tiles, true);
  }
}
