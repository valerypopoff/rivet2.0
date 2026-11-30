import { spawn, type ChildProcess } from 'node:child_process';
import { executionNodeArguments, executionOwnerPath } from './launch.js';
import type { Duplex } from 'node:stream';
import { HostedExecutionCapacityError } from './capacity-error.js';
import { ExecutionMessageSender } from './message-sender.js';
import { ExecutionFrameReader, writeExecutionFrame } from './frame-stream.js';
import { recordStudioMetrics, type MetricsExecutionPool, type StudioMetrics } from '../metrics.js';
import { launchExecutionGuard, type ExecutionProcessGuard } from './process-guard.js';
import { RunServices, type HostedRunServices } from './run-services.js';
import {
  recordingMemory,
  type EncodedRecordingCapture,
  type RecordingCreditLease,
} from '../routes/workflows/recording-memory.js';
import {
  CAPTURE_CREDIT_FRAME_BYTES,
  decodeCaptureCredit,
  encodeCaptureCredit,
  unpackCaptureCredit,
} from './capture-credits.js';
import { RECORDING_SETTLEMENT_TIMEOUT_MS } from '../routes/workflows/execution-session.js';
import {
  decodeExecutionMessage,
  encodeExecutionMessage,
  executionFailure,
  restoreExecutionFailure,
  HOSTED_EXECUTION_PROTOCOL,
  type ExecutionDefinition,
  type ExecutionMessage,
  type ExecutionInput,
  type ExecutionResult,
} from './protocol.js';

export type SettledExecution = ExecutionResult & { recordingCapture?: EncodedRecordingCapture };
export type ExecutionObserver = {
  debugger?: boolean;
  progress?: boolean;
  ready(
    send: (control: Extract<ExecutionMessage, { type: 'debug-control' }>['control'], args: unknown[]) => void,
  ): void;
  event(json: string, prompt?: number): void;
  settled(): void;
};
export type ExecutionReservation = {
  run(
    definition: ExecutionDefinition,
    request: ExecutionInput,
    runtime: HostedRunServices,
    foreground?: (message: Extract<ExecutionMessage, { type: 'foreground' }>) => void,
    signal?: AbortSignal,
    observer?: ExecutionObserver,
  ): Promise<SettledExecution>;
  /** Releases only unused preparation; active execution still owns its slot. */
  dispose(): void;
};
/** A durable trial can run a target and evaluator graphs sequentially while
 * retaining one capacity slot. Each call is a new explicit root, never replay. */
export type ExecutionLease = ExecutionReservation;
type Active = {
  id: number;
  services: RunServices;
  foreground(message: Extract<ExecutionMessage, { type: 'foreground' }>): void;
  resolve(value: SettledExecution): void;
  reject(error: Error): void;
  cleanup(): void;
  failure?: Error;
  settling?: boolean;
  foregroundSent?: boolean;
  lastCallId: number;
  recordingCapture?: EncodedRecordingCapture;
  credits: RecordingCreditLease;
  observer?: ExecutionObserver;
};
/** Owns one already-launched process. Process creation stays in the pool. */
export class ExecutionWorker {
  private readonly child: ChildProcess;
  readonly #ready: Promise<void>;
  readonly #exit: Promise<void>;
  readonly #known = new Set<string>();
  readonly #sender: ExecutionMessageSender;
  readonly #frames: ExecutionFrameReader;
  #active?: Active;
  #nextId = 0;
  #definition?: { id: number; key: string; resolve(): void; reject(error: Error): void };
  #alive = true;
  #failure?: Error;
  #retirement?: Promise<void>;
  #registered = false;
  #registration?: Promise<void>;
  #prepared = false;
  #retirementNotified = false;
  #reserved = false;
  constructor(
    private readonly guard: Pick<ExecutionProcessGuard, 'register' | 'terminate'>,
    child: ChildProcess,
    beforeStart: bigint,
    messagePort: Duplex,
    private readonly onRetired?: (worker: ExecutionWorker) => void,
    creditPort?: Duplex,
  ) {
    this.child = child;
    this.#sender = new ExecutionMessageSender(
      (bytes, done) => {
        writeExecutionFrame(messagePort, bytes, done);
      },
      (error) => {
        void this.retire(error).catch(() => undefined);
      },
    );
    let ready!: () => void;
    let failed!: (error: Error) => void;
    const announced = new Promise<void>((resolve, reject) => {
      ready = resolve;
      failed = reject;
    });
    void announced.catch(() => undefined);
    this.#exit = new Promise((resolve) =>
      this.child.once('close', () => {
        this.#frames.close();
        this.#sender.close();
        this.#alive = false;
        failed(this.#failure ?? new Error('Execution process exited during startup.'));
        resolve();
        void this.retire(this.#failure ?? new Error('Execution process exited; no work was replayed.')).catch(
          () => undefined,
        );
      }),
    );
    this.child.on('error', (error) => {
      failed(error);
      void this.retire(error).catch(() => undefined);
    });
    if (creditPort) {
      let buffered = Buffer.alloc(0);
      let lastSequence = 0;
      const fail = (error: Error) => {
        void this.retire(error).catch(() => undefined);
      };
      creditPort.on('error', fail);
      creditPort.on('close', () => {
        if (!this.#failure && this.#alive) fail(new Error('Capture credit channel closed.'));
      });
      creditPort.on('data', (data: Buffer) => {
        try {
          if (buffered.length + data.length > CAPTURE_CREDIT_FRAME_BYTES)
            throw new Error('Invalid capture credit request.');
          buffered = Buffer.concat([buffered, data]);
          if (buffered.length < CAPTURE_CREDIT_FRAME_BYTES) return;
          const request = decodeCaptureCredit(buffered);
          buffered = Buffer.alloc(0);
          const active = this.#active;
          if (!active || request.root !== active.id || request.sequence <= lastSequence)
            throw new Error('Capture credit request does not own this execution.');
          lastSequence = request.sequence;
          const requested = unpackCaptureCredit(request.value);
          const reduction = requested.bytes <= active.credits.bytes && requested.captures <= active.credits.captures;
          const allowed =
            (reduction || (!this.#failure && active.services.isCapturing)) &&
            active.credits.resize(requested.bytes, requested.captures);
          creditPort.write(
            encodeCaptureCredit({ root: request.root, sequence: request.sequence, value: allowed ? 1 : 0 }),
          );
        } catch (error) {
          fail(error instanceof Error ? error : new Error('Invalid capture credit request.'));
        }
      });
    }
    const receive = (raw: unknown) => {
      if (this.#failure) return; // Retirement owns settlement from this point.
      try {
        const message = decodeExecutionMessage(raw);
        if (message.type === 'ready' || message.type === 'bootstrap') {
          const afterStart = process.hrtime.bigint();
          if (typeof message.nowNs !== 'bigint' || message.nowNs < beforeStart || message.nowNs > afterStart)
            throw new Error('Execution worker clock is incompatible with its owner.');
          if (message.type === 'bootstrap') {
            if (this.#registration) throw new Error('Execution process attempted to register twice.');
            this.#registration = guard.register(child.pid!).then(() => {
              this.#registered = true;
              if (!this.#failure) this.send({ type: 'activate' });
            });
            void this.#registration.catch((error: Error) => {
              failed(error);
              void this.retire(error).catch(() => {});
            });
          } else {
            if (!this.#registered) throw new Error('Execution process loaded before OS ownership was established.');
            ready();
          }
          return;
        }
        if (message.type === 'defined' && message.id === this.#definition?.id) {
          if (message.key !== this.#definition.key)
            throw new Error('Execution definition acknowledgement does not match.');
          for (const key of message.evicted) this.#known.delete(key);
          if (message.cached) this.#known.add(message.key);
          else this.#known.delete(message.key);
          const pending = this.#definition;
          this.#definition = undefined;
          pending.resolve();
          return;
        }
        if (message.type === 'fatal') throw restoreExecutionFailure(message.error);
        const active = this.#active;
        if (!active || !('id' in message) || message.id !== active.id) return;
        if (active.settling) throw new Error('Execution message arrived after settlement.');
        if (message.type === 'call') {
          // A local serialization rejection consumes an ID without sending it.
          // Strictly increasing IDs reject duplicates without poisoning recovery.
          if (message.callId <= active.lastCallId) throw new Error('Invalid execution service request.');
          active.lastCallId = message.callId;
          void active.services
            .invoke(message.method, message.args)
            .then(
              (value) => {
                if (!this.#failure && this.#active === active)
                  this.send({ type: 'reply', id: active.id, callId: message.callId, value });
              },
              (error) => {
                if (!this.#failure && this.#active === active)
                  this.send({ type: 'reply', id: active.id, callId: message.callId, error: executionFailure(error) });
              },
            )
            .catch((error) => {
              void this.retire(error).catch(() => undefined);
            });
        } else if (message.type === 'debug-event') {
          try {
            active.observer?.event(message.json, message.prompt);
          } catch {
            /* Debugger observations do not own graph success. */
          }
        } else if (message.type === 'foreground') {
          if (active.foregroundSent) throw new Error('Execution sent more than one foreground result.');
          active.foregroundSent = true;
          try {
            active.foreground(message);
          } catch (error) {
            active.failure = error instanceof Error ? error : new Error(String(error));
          }
        } else if (message.type === 'result') {
          if (active.credits.bytes !== 0 || active.credits.captures !== 0)
            throw new Error('Execution completed with unsettled capture credits.');
          if (!active.foregroundSent && !message.result.failure)
            throw new Error('Execution completed without a foreground response or failure.');
          active.settling = true;
          active.recordingCapture = message.result.recordingId
            ? active.services.takeCapture(message.result.recordingId)
            : undefined;
          active.services.close();
          void active.services
            .settle()
            .then(() => {
              if (this.#active !== active || this.#failure) return;
              this.#active = undefined;
              active.credits.release();
              active.cleanup();
              active.resolve({
                ...message.result,
                recordingCapture: active.recordingCapture,
                ...(active.failure && !message.result.failure ? { failure: executionFailure(active.failure) } : {}),
              });
            })
            .catch((error) => {
              void this.retire(error).catch(() => undefined);
            });
        }
      } catch (error) {
        failed(error as Error);
        void this.retire(error as Error).catch(() => undefined);
      }
    };
    this.child.on('message', (raw) => {
      try {
        const message = decodeExecutionMessage(raw);
        if (message.type !== 'bootstrap' && message.type !== 'ready') throw new Error('Invalid bootstrap message.');
        receive(raw);
      } catch (error) {
        failed(error as Error);
        void this.retire(error as Error).catch(() => undefined);
      }
    });
    this.#frames = new ExecutionFrameReader(messagePort, receive, (error) => {
      failed(error);
      void this.retire(error).catch(() => undefined);
    });
    this.#ready = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          announced,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('Execution startup deadline exceeded.')), 30_000);
          }),
        ]);
        if (this.#failure) throw this.#failure;
        await this.#registration;
        if (this.#failure) throw this.#failure;
        this.#prepared = true;
      } catch (error) {
        await this.retire(error as Error);
        throw error;
      } finally {
        clearTimeout(timer);
      }
    })();
    void this.#ready.catch(() => undefined);
  }
  get available() {
    return this.#prepared && !this.#reserved && !this.#failure && this.#alive;
  }
  get alive() {
    return this.#alive;
  }
  get reserved() {
    return this.#reserved;
  }
  get acceptedOperations() {
    return this.#active?.services.pending ?? 0;
  }
  get state(): 'warming' | 'ready' | 'busy' | 'retiring' | 'stopped' {
    if (this.#failure || !this.#alive) return this.#alive ? 'retiring' : 'stopped';
    if (!this.#prepared) return 'warming';
    return this.#reserved ? 'busy' : 'ready';
  }
  reserve(): void {
    if (!this.available) throw new Error('Execution worker is not available.');
    this.#reserved = true;
  }
  release(): void {
    this.#reserved = false;
  }
  prepare() {
    return this.#ready;
  }
  guardLost(error: Error): void {
    // Request termination through the known process handle, but do not release its run/capacity: without
    // the guardian, process-tree settlement has not been proved.
    void this.retire(error).catch(() => undefined);
    if (this.#alive) {
      try {
        this.child.kill(process.platform === 'linux' ? 'SIGTERM' : 'SIGKILL');
      } catch {
        /* Remain fenced if the OS refuses termination. */
      }
    }
  }
  private send(message: ExecutionMessage) {
    if (!this.#alive || this.#failure) throw this.#failure ?? new Error('Execution worker is not running.');
    if (message.type === 'activate') {
      this.child.send(encodeExecutionMessage(message), (error) => {
        if (error) void this.retire(error).catch(() => undefined);
      });
    } else this.#sender.send(message);
  }
  async run(
    definition: ExecutionDefinition,
    request: ExecutionInput,
    runtime: HostedRunServices,
    foreground: Active['foreground'],
    signal?: AbortSignal,
    observer?: ExecutionObserver,
  ): Promise<SettledExecution> {
    await this.prepare();
    signal?.throwIfAborted();
    if (!this.#known.has(definition.key))
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          void this.retire(new Error('Execution definition preparation did not complete.')).catch(() => undefined);
        }, 30_000);
        const abort = () => {
          const reason = signal?.reason;
          void this.retire(reason instanceof Error ? reason : new Error('Execution cancelled before dispatch.')).catch(
            () => undefined,
          );
        };
        const cleanup = () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', abort);
        };
        this.#definition = {
          id: ++this.#nextId,
          key: definition.key,
          resolve: () => {
            cleanup();
            resolve();
          },
          reject: (error) => {
            cleanup();
            reject(error);
          },
        };
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) {
          abort();
          return;
        }
        try {
          this.send({ type: 'define', id: this.#definition.id, definition });
        } catch (error) {
          cleanup();
          this.#definition = undefined;
          reject(error);
        }
      });
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const services = new RunServices(runtime);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const abort = () => {
        services.close();
        try {
          this.send({ type: 'abort', id: this.#active!.id });
        } catch (error) {
          void this.retire(error as Error).catch(() => undefined);
        }
        timer ??= setTimeout(() => {
          void this.retire(new Error('Cancelled execution did not settle.')).catch(() => undefined);
        }, RECORDING_SETTLEMENT_TIMEOUT_MS);
      };
      const id = ++this.#nextId;
      this.#active = {
        id,
        services,
        foreground,
        resolve,
        reject,
        lastCallId: 0,
        credits: recordingMemory.createCreditLease(),
        observer,
        cleanup: () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', abort);
          try {
            observer?.settled();
          } catch {
            /* Observer cleanup cannot retain an already settled execution. */
          }
        },
      };
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) {
        this.#active.cleanup();
        this.#active.credits.release();
        services.close();
        this.#active = undefined;
        reject(signal.reason);
        return;
      }
      try {
        observer?.ready((control, args) => {
          if (this.#active?.id !== id || this.#active.settling) return;
          this.send({ type: 'debug-control', id, control, args });
        });
        this.send({
          type: 'start',
          id,
          request: {
            ...request,
            definition: definition.key,
            capabilities: services.capabilities,
            observe: observer?.debugger ?? !!observer,
            progress: observer?.progress,
          },
        });
      } catch (error) {
        this.#active.cleanup();
        this.#active.credits.release();
        this.#active = undefined;
        services.close();
        reject(error);
      }
    });
  }
  retire(error = new Error('Execution worker is closing.')): Promise<void> {
    if (this.#retirement) return this.#retirement;
    this.#failure ??= error;
    const active = this.#active;
    active?.services.close();
    const attempt = (async () => {
      // A registration already sent to the guardian must settle before deciding
      // which owner confirms termination. No late registration can outlive close.
      await this.#registration?.catch(() => undefined);
      if (this.#registered) await this.guard.terminate(this.child.pid!);
      else if (this.#alive) this.child.kill('SIGKILL');
      await this.#exit;
      // Guardian and process exit are both confirmed. Dead raw allocations no
      // longer consume capacity while parent-owned child metadata is retained.
      // Accepted operations still keep the execution/slot fenced below.
      active?.credits.release();
      await active?.services.settle();
      if (active?.recordingCapture) recordingMemory.discard(active.recordingCapture);
      this.#definition?.reject(this.#failure!);
      this.#definition = undefined;
      this.#active = undefined;
      active?.cleanup();
      active?.reject(this.#failure!);
      if (!this.#retirementNotified) {
        this.#retirementNotified = true;
        this.onRetired?.(this);
      }
    })();
    this.#retirement = attempt;
    void attempt.catch(() => {
      if (this.#retirement === attempt) this.#retirement = undefined;
    });
    return attempt;
  }
}

function launchWorker(
  guard: ExecutionProcessGuard,
  semiSpaceSizeMb: number | undefined,
  onRetired: (worker: ExecutionWorker) => void,
): ExecutionWorker {
  const beforeStart = process.hrtime.bigint();
  const args = [
    ...(semiSpaceSizeMb ? [`--max-semi-space-size=${semiSpaceSizeMb}`] : []),
    ...executionNodeArguments('process-worker', HOSTED_EXECUTION_PROTOCOL),
  ];
  const owner = executionOwnerPath();
  const child = spawn(
    process.platform === 'linux' ? owner : process.execPath,
    process.platform === 'linux' ? ['--parent', String(process.pid), process.execPath, ...args] : args,
    {
      windowsHide: true,
      detached: process.platform === 'linux',
      // Credits deliberately use synchronous reads. The frame stream uses
      // overlapped I/O on Windows; an ordinary inherited pipe can stall its
      // second asynchronous write. On POSIX this is equivalent to 'pipe'.
      stdio: ['ignore', 'inherit', 'inherit', 'ipc', 'pipe', 'overlapped'],
      env: { ...process.env, RIVET_CAPTURE_CREDIT_FD: '4', RIVET_EXECUTION_FRAME_FD: '5' },
      serialization: 'advanced',
    },
  );
  return new ExecutionWorker(
    guard,
    child,
    beforeStart,
    child.stdio.at(5) as Duplex,
    onRetired,
    child.stdio[4] as Duplex,
  );
}

type WorkerSlot = {
  index: number;
  reduced?: boolean;
  worker?: ExecutionWorker;
  replacements: number;
  fenced: boolean;
  exhausted?: boolean;
  reserved: boolean;
  waiting: Set<{ resolve(worker: ExecutionWorker): void; reject(error: Error): void }>;
  timer?: ReturnType<typeof setTimeout>;
};

/** One bounded process pool. Callers keep their existing admission/lease policy;
 * this has no waiting queue and never replays or falls back after a failure. */
export class HostedExecutionSupervisor {
  readonly #guard: ExecutionProcessGuard;
  readonly #slots: WorkerSlot[];
  readonly #semiSpaceSizeMb?: number;
  #prepared = false;
  #preparing?: Promise<void>;
  #closing = false;
  #failure?: Error;
  #close?: Promise<void>;
  #limit: number;
  #resizing: Promise<void> = Promise.resolve();
  readonly #metricPool?: MetricsExecutionPool;
  #event(event: Parameters<StudioMetrics['recordHostedExecutionEvent']>[1]) {
    if (this.#metricPool)
      recordStudioMetrics((metrics) => metrics.recordHostedExecutionEvent(this.#metricPool!, event));
  }
  constructor(options: { size: number; semiSpaceSizeMb?: number; metricPool?: MetricsExecutionPool }) {
    if (!Number.isSafeInteger(options.size) || options.size < 1 || options.size > 10_000)
      throw new Error('Invalid execution pool capacity.');
    if (
      options.semiSpaceSizeMb !== undefined &&
      (!Number.isSafeInteger(options.semiSpaceSizeMb) || options.semiSpaceSizeMb < 1 || options.semiSpaceSizeMb > 64)
    )
      throw new Error('Invalid execution heap configuration.');
    this.#limit = options.size;
    this.#metricPool = options.metricPool;
    this.#slots = Array.from({ length: options.size }, (_, index) => ({
      index,
      replacements: 0,
      fenced: false,
      reserved: false,
      waiting: new Set(),
    }));
    this.#semiSpaceSizeMb = options.semiSpaceSizeMb;
    this.#guard = launchExecutionGuard((error) => {
      this.#event('guardian_lost');
      this.#failure = error;
      this.beginDrain();
      for (const slot of this.#slots) slot.worker?.guardLost(error);
    });
  }
  #launch(slot: WorkerSlot): void {
    clearTimeout(slot.timer);
    slot.timer = undefined;
    slot.exhausted = false;
    this.#event('started');
    slot.worker = launchWorker(this.#guard, this.#semiSpaceSizeMb, (worker) => {
      if (slot.worker !== worker) return;
      this.#event('retired');
      slot.fenced = true;
      // Initial startup remains atomic. Runtime replacements never overlap an
      // unconfirmed old process tree or accepted parent operation.
      if (
        !this.#prepared ||
        this.#closing ||
        this.#failure ||
        slot.replacements >= 3 ||
        (slot.index >= this.#limit && !slot.reserved)
      ) {
        this.#notifySlot(slot);
        return;
      }
      const waitMs = 250 * 2 ** slot.replacements++;
      slot.timer = setTimeout(() => {
        slot.timer = undefined;
        if (this.#closing || this.#failure || (slot.index >= this.#limit && !slot.reserved)) return;
        try {
          this.#launch(slot);
        } catch {
          this.#event('replacement_failed');
          slot.fenced = true;
          slot.exhausted = true;
          this.#notifySlot(slot);
        }
      }, waitMs);
      slot.timer.unref?.();
    });
    void slot.worker.prepare().then(
      () => {
        this.#event('ready');
        if (slot.worker?.state === 'ready') slot.fenced = false;
        this.#notifySlot(slot);
      },
      () => this.#event(this.#prepared ? 'replacement_failed' : 'startup_failed'),
    );
  }
  async prepare(): Promise<void> {
    this.#assertAccepting();
    if (this.#preparing) return this.#preparing;
    this.#preparing = (async () => {
      // Import/compile spikes are bounded independently of steady capacity.
      for (let offset = 0; offset < this.#slots.length; offset += 4) {
        this.#assertAccepting();
        const batch = this.#slots.slice(offset, offset + 4);
        for (const slot of batch) this.#launch(slot);
        await Promise.all(batch.map((slot) => slot.worker!.prepare()));
      }
      this.#assertAccepting();
      this.checkHealth();
      this.#prepared = true;
    })().catch(async (error) => {
      await this.close();
      throw error;
    });
    return this.#preparing;
  }
  checkHealth(): void {
    this.#assertAccepting();
    if (
      this.#slots.slice(0, this.#limit).some((slot) => !slot.worker || !['ready', 'busy'].includes(slot.worker.state))
    )
      throw new Error('Execution capacity is not fully ready.');
  }
  #assertAccepting(): void {
    if (this.#failure)
      throw new Error('Execution guardian is unavailable; runtime is fenced.', { cause: this.#failure });
    if (this.#closing) throw new Error('Execution runtime is draining.');
  }
  get stats() {
    return {
      target: this.#limit,
      workers: this.#slots.filter((slot) => slot.worker?.alive).length,
      active: this.#slots.filter((slot) => slot.reserved).length,
      ready: this.#slots.filter((slot) => slot.index < this.#limit && !slot.reserved && slot.worker?.state === 'ready')
        .length,
      warming: this.#slots.filter((slot) => slot.worker?.state === 'warming').length,
      retiring: this.#slots.filter((slot) => slot.worker?.state === 'retiring').length,
      fenced: this.#slots.filter((slot) => slot.fenced).length,
      acceptedOperations: this.#slots.reduce((count, slot) => count + (slot.worker?.acceptedOperations ?? 0), 0),
    };
  }
  reserve(): ExecutionReservation {
    const lease = this.reserveLease();
    let used = false;
    return {
      async run(...args) {
        if (used) throw new Error('An execution reservation can run only once.');
        used = true;
        try {
          return await lease.run(...args);
        } finally {
          lease.dispose();
        }
      },
      dispose: () => lease.dispose(),
    };
  }
  #notifySlot(slot: WorkerSlot): void {
    const worker = slot.worker;
    const unavailable =
      this.#closing ||
      this.#failure ||
      slot.exhausted ||
      (slot.replacements >= 3 && slot.fenced && !slot.timer && (!worker?.alive || worker.state === 'stopped'));
    if (!unavailable && !worker?.available) return;
    for (const waiter of slot.waiting) {
      if (unavailable) waiter.reject(this.#failure ?? new Error('Execution slot is unavailable.'));
      else waiter.resolve(worker!);
    }
    slot.waiting.clear();
  }
  #waitForSlot(slot: WorkerSlot, signal?: AbortSignal): Promise<ExecutionWorker> {
    signal?.throwIfAborted();
    if (slot.worker?.available) return Promise.resolve(slot.worker);
    this.#assertAccepting();
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        slot.waiting.delete(waiter);
        signal?.removeEventListener('abort', aborted);
      };
      const waiter = {
        resolve(worker: ExecutionWorker) {
          cleanup();
          resolve(worker);
        },
        reject(error: Error) {
          cleanup();
          reject(error);
        },
      };
      const aborted = () =>
        waiter.reject(signal?.reason instanceof Error ? signal.reason : new Error('Execution preparation cancelled.'));
      slot.waiting.add(waiter);
      signal?.addEventListener('abort', aborted, { once: true });
      this.#notifySlot(slot);
    });
  }
  reserveLease(): ExecutionLease {
    this.#assertAccepting();
    if (!this.#prepared) throw new Error('Execution runtime is not ready.');
    const slot = this.#slots.find((value) => value.index < this.#limit && !value.reserved && value.worker?.available);
    if (!slot) {
      this.#event('capacity_rejected');
      throw new HostedExecutionCapacityError();
    }
    slot.reserved = true;
    let running = false;
    let disposed = false;
    const ready = (signal?: AbortSignal) => this.#waitForSlot(slot, signal);
    const released = () => {
      slot.reserved = false;
      if (slot.index >= this.#limit && !this.#closing) void this.resize(this.#limit).catch(() => {});
    };
    return {
      async run(definition, request, runtime, foreground = () => {}, signal, observer) {
        if (running || disposed) throw new Error('An execution lease must run sequentially until disposed.');
        running = true;
        let worker: ExecutionWorker | undefined;
        try {
          worker = await ready(signal);
          worker.reserve();
          const result = await worker.run(definition, request, runtime, foreground, signal, observer);
          slot.replacements = 0;
          return result;
        } finally {
          worker?.release();
          running = false;
          if (disposed) released();
        }
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        if (!running) released();
      },
    };
  }
  async run(
    definition: ExecutionDefinition,
    request: ExecutionInput,
    runtime: HostedRunServices,
    foreground: Active['foreground'] = () => {},
    signal?: AbortSignal,
    observer?: ExecutionObserver,
  ): Promise<SettledExecution> {
    return await this.reserve().run(definition, request, runtime, foreground, signal, observer);
  }
  /** Policy changes never interrupt an accepted lease. New capacity prewarms
   * in bounded batches; removed idle processes are physically retired. */
  resize(size: number): Promise<void> {
    this.#assertAccepting();
    if (!this.#prepared) throw new Error('Execution runtime is not ready.');
    if (!Number.isSafeInteger(size) || size < 1 || size > 10_000) throw new Error('Invalid execution pool capacity.');
    this.#limit = size;
    while (this.#slots.length < size)
      this.#slots.push({
        index: this.#slots.length,
        replacements: 0,
        fenced: false,
        reserved: false,
        waiting: new Set(),
      });
    const operation = this.#resizing
      .catch(() => {})
      .then(async () => {
        this.#assertAccepting();
        const pending: WorkerSlot[] = [];
        for (const slot of this.#slots) {
          if (slot.index >= this.#limit) {
            if (!slot.reserved) {
              clearTimeout(slot.timer);
              slot.timer = undefined;
              if (slot.worker) {
                slot.reduced = true;
                await slot.worker.retire(new Error('Execution capacity was reduced.'));
              }
            }
          } else if (!slot.worker || slot.reduced) pending.push(slot);
        }
        for (let offset = 0; offset < pending.length; offset += 4) {
          this.#assertAccepting();
          const batch = pending.slice(offset, offset + 4).filter((slot) => slot.index < this.#limit);
          for (const slot of batch) {
            await slot.worker?.retire();
            this.#assertAccepting();
            if (slot.index >= this.#limit) continue;
            slot.reduced = false;
            slot.replacements = 0;
            this.#launch(slot);
          }
          await Promise.all(
            batch.filter((slot) => slot.index < this.#limit && slot.worker).map((slot) => slot.worker!.prepare()),
          );
        }
      });
    this.#resizing = operation;
    return operation;
  }
  close(): Promise<void> {
    if (this.#close) return this.#close;
    this.beginDrain();
    const attempt = (async () => {
      await Promise.all(this.#slots.map((slot) => slot.worker?.retire()));
      await this.#guard.close();
    })();
    this.#close = attempt;
    void attempt.catch(() => {
      if (this.#close === attempt) this.#close = undefined;
    });
    return attempt;
  }
  beginDrain(): void {
    this.#closing = true;
    for (const slot of this.#slots) {
      clearTimeout(slot.timer);
      slot.timer = undefined;
      this.#notifySlot(slot);
    }
  }
}
