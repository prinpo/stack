import { Child, ChildPool, DELAY_TIME_1, type Job, type Processor, Worker } from "bullmq";
import { setTimeout as sleep } from "node:timers/promises";

import { observeWorker } from "./worker-identity";

type PoolOptions = ConstructorParameters<typeof ChildPool>[0];

/** BullMQ registers children after init and removes them before they exit. */
class JobsChildPool extends ChildPool {
  // Keep the in-flight hard kill until exit. A deadline can overlap terminate().
  private readonly owned = new Map<Child, Promise<void> | undefined>();
  private stopped = false;

  constructor(private configuration: PoolOptions) {
    super(configuration);
  }

  override async retain(processFile: string) {
    if (this.stopped) throw new Error("Jobs processor pool is closed");
    const free = this.getFree(processFile).pop();
    if (free) {
      this.retained[free.pid] = free;
      return free;
    }
    const child = new Child(this.configuration.mainFile!, processFile, this.configuration);
    this.owned.set(child, undefined);
    child.once("exit", () => {
      this.owned.delete(child);
      this.remove(child);
    });
    try {
      await child.init();
      if (this.stopped || child.hasProcessExited())
        throw new Error("Jobs processor closed during initialization");
      this.retained[child.pid] = child;
      return child;
    } catch (error) {
      if (child.childProcess || child.worker) await this.killOwned(child);
      else this.owned.delete(child);
      throw error;
    }
  }

  async dispose(report: (error: unknown) => void) {
    await Promise.all(
      this.getAllFree().map(async (child) => {
        const done = Promise.withResolvers<void>();
        let failure: Error | undefined;
        const message = (reply: { cmd?: string; error?: string }) => {
          if (reply.cmd === "stack:dispose-failed") {
            failure = new Error(reply.error);
            report(failure);
          }
          if (reply.cmd === "stack:disposed") {
            if (failure) done.reject(failure);
            else if (reply.error) done.reject(new Error(reply.error));
            else done.resolve();
          }
        };
        const exited = () => done.reject(new Error("Processor exited during cleanup"));
        child.on("message", message);
        child.once("exit", exited);
        try {
          await Promise.all([child.send({ cmd: "stack:dispose" }), done.promise]);
        } finally {
          child.off("message", message);
          child.off("exit", exited);
        }
      }),
    );
  }

  private killOwned(child: Child) {
    const pending = this.owned.get(child);
    if (pending || !this.owned.has(child)) return pending;
    this.remove(child);
    const killed = child.kill("SIGKILL");
    this.owned.set(child, killed);
    return killed;
  }

  /** Send every kill before the host exits. There is no time left to await exits. */
  forceStop() {
    this.stopped = true;
    for (const child of this.owned.keys()) {
      if (child.childProcess || child.worker) void this.killOwned(child)?.catch(console.error);
    }
  }

  async terminate() {
    this.stopped = true;
    await Promise.all(
      [...this.owned.keys()].map(async (child) => {
        // Child.init awaits argument conversion before spawning. Wait for that
        // handle (not processor-module initialization) so it cannot spawn later
        // outside our cleanup. A failed init releases ownership.
        while (!child.childProcess && !child.worker && this.owned.has(child))
          await new Promise((resolve) => setTimeout(resolve, 0));
        if (child.childProcess || child.worker) await this.killOwned(child);
      }),
    );
  }
}

/** Count whole native attempts, through persistence and special control-flow exits. */
export class JobsWorker extends Worker<unknown, unknown> {
  private attempts = 0;
  private readonly idle = Promise.withResolvers<void>();
  private readonly closeDelay = new AbortController();
  private draining = false;
  private forced = false;
  // BullMQ calls createSandbox from its constructor, before subclass field initialization.
  declare private sandboxPool: JobsChildPool | undefined;

  declare private processorFile: string;

  onRunExit?: (cause?: unknown) => void;

  private withdraw?: () => Promise<void>;
  private removing?: Promise<void>;
  announce(report: (error: Error) => void) {
    this.withdraw = observeWorker(this, () => this.attempts, report);
  }

  private stopReporting() {
    return (this.removing ??= this.withdraw?.());
  }

  override run() {
    // BullMQ can start another loop internally on resume. Observe each real
    // run, leaving a duplicate run() call's rejection to its caller.
    if (this.isRunning() || this.isPaused()) return super.run();
    const running = super.run();
    void running
      .then(
        () => {
          if (!this.isPaused() && !this.isRunning()) {
            void this.stopReporting();
            return this.onRunExit?.();
          }
        },
        (cause) => {
          void this.stopReporting();
          return this.onRunExit?.(cause);
        },
      )
      .catch(console.error);
    return running;
  }

  async preflight() {
    const pool = this.sandboxPool!;
    const child = await pool.retain(this.processorFile);
    pool.release(child);
  }

  override async delay(milliseconds?: number, controller?: Parameters<Worker["delay"]>[1]) {
    if (controller) return super.delay(milliseconds, controller);
    // Native reconnect delays can lack a controller. Cancel those on close too.
    try {
      await sleep(milliseconds || DELAY_TIME_1, undefined, { signal: this.closeDelay.signal });
    } catch (error) {
      if (!this.closeDelay.signal.aborted) throw error;
    }
  }

  override close(force?: boolean) {
    void this.stopReporting();
    const closing = super.close(force);
    this.closeDelay.abort();
    return closing;
  }

  protected override createSandbox(processor: string | URL | null | Processor<unknown, unknown>) {
    // BullMQ's documented customization seam invokes us after creating its pool.
    // Pool/config access is private in 6.7.6; keep this pinned integration here.
    const pool: unknown = Reflect.get(this, "childPool");
    if (!(pool instanceof ChildPool)) throw new Error("Unsupported BullMQ processor pool");
    const configuration: PoolOptions = Reflect.get(pool, "opts");
    this.sandboxPool = new JobsChildPool(configuration);
    Reflect.set(this, "childPool", this.sandboxPool);
    this.processorFile = String(processor);
    super.createSandbox(processor);
  }

  override async processJob(...args: Parameters<Worker<unknown, unknown>["processJob"]>) {
    // A Redis fetch can already have acquired a lock when pause or close starts.
    // Leave that job for native stalled recovery instead of invoking a late handler.
    if (this.draining) return;
    this.attempts++;
    try {
      return await super.processJob(...args);
    } finally {
      if (--this.attempts === 0 && this.draining) this.idle.resolve();
    }
  }

  protected override callProcessJob(
    job: Job<unknown, unknown>,
    token: string,
    signal?: AbortSignal,
  ) {
    if (this.forced) throw new Error("Jobs runtime is shutting down");
    return super.callProcessJob(job, token, signal);
  }

  async drain() {
    this.draining = true;
    if (!this.attempts) this.idle.resolve();
    await Promise.all([this.stopReporting(), this.pause(true)]);
    await this.idle.promise;
  }

  forceStopSandbox() {
    this.sandboxPool?.forceStop();
  }

  async shutdown(force: boolean, report: (error: unknown) => void) {
    try {
      if (force) {
        this.forced = true;
        this.cancelAllJobs("Jobs runtime is shutting down");
        // Stop interrupted attempts from recording a terminal failure.
        await this.getBackend().close(true);
      }
      await this.sandboxPool?.dispose(report);
    } catch (error) {
      force = true;
      report(error);
    } finally {
      try {
        if (force) await this.sandboxPool?.terminate();
      } finally {
        await this.close(true);
      }
    }
  }
}

export type ProcessingJob = Pick<
  Job<unknown, unknown>,
  "name" | "data" | "progress" | "updateData" | "updateProgress"
> & { moveToWait(token?: string): Promise<number | void> };
