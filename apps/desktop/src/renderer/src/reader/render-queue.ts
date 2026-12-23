interface Job {
  priority: number;
  flag: { cancelled: boolean };
  run(): Promise<void>;
  cancel(): void;
  started: boolean;
  start: (flag: { cancelled: boolean }, onCancel: (fn: () => void) => void) => Promise<void>;
  cancelFns: Array<() => void>;
  rerunRequested: boolean;
  rerunPriority: number;
}

/**
 * Small render scheduler: at most `maxConcurrent` page renders in flight,
 * nearest-to-viewport jobs first. Jobs are keyed (page number + zoom) so
 * re-enqueues update priority instead of duplicating work; a re-enqueue that
 * arrives while the job is already running is remembered and the job is
 * restarted right after it settles (this happens when `active` toggles
 * quickly while a render is still in flight).
 */
export class RenderScheduler {
  private jobs = new Map<string, Job>();
  private running = 0;

  constructor(private readonly maxConcurrent = 2) {}

  enqueue(
    key: string,
    priority: number,
    start: (flag: { cancelled: boolean }, onCancel: (fn: () => void) => void) => Promise<void>,
  ): void {
    const existing = this.jobs.get(key);
    if (existing) {
      if (!existing.started) {
        existing.priority = priority;
        existing.start = start;
        return;
      }
      existing.rerunRequested = true;
      existing.rerunPriority = priority;
      existing.start = start;
      return;
    }
    const job: Job = {
      priority,
      flag: { cancelled: false },
      started: false,
      start,
      cancelFns: [],
      rerunRequested: false,
      rerunPriority: priority,
      run: () => job.start(job.flag, fn => job.cancelFns.push(fn)),
      cancel: () => {
        job.flag.cancelled = true;
        for (const fn of job.cancelFns) {
          try {
            fn();
          } catch { /* noop */ }
        }
      },
    };
    this.jobs.set(key, job);
    this.pump();
  }

  remove(key: string): void {
    const job = this.jobs.get(key);
    if (!job) return;
    job.cancel();
    if (!job.started) this.jobs.delete(key);
  }

  private pump(): void {
    while (this.running < this.maxConcurrent && this.jobs.size > 0) {
      let bestKey: string | null = null;
      let bestPriority = Infinity;
      for (const [key, job] of this.jobs) {
        if (job.started) continue;
        if (job.priority < bestPriority) {
          bestPriority = job.priority;
          bestKey = key;
        }
      }
      if (bestKey === null) return;
      const key = bestKey;
      const job = this.jobs.get(key)!;
      job.started = true;
      this.running += 1;
      void job
        .run()
        .catch(err => {
          if (!(err?.name === 'RenderingCancelledException') && !job.flag.cancelled) {
            console.error('[render-queue] 页面渲染失败:', err?.message ?? err);
          }
        })
        .finally(() => {
          this.jobs.delete(key);
          this.running -= 1;
          if (job.rerunRequested && !job.flag.cancelled) {
            job.rerunRequested = false;
            job.flag.cancelled = false;
            job.started = false;
            job.cancelFns.length = 0;
            job.priority = job.rerunPriority;
            this.jobs.set(key, job);
          }
          this.pump();
        });
    }
  }
}
