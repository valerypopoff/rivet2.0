import {
  ExecutionRecorder,
  webAppUserInputPolicy,
  type DatasetProvider,
  type NodeCreateProcessorOptions,
  type RunRivetWebAppActionOptions,
  type SubgraphProjectRun,
  type WorkflowEventSender,
} from '@valerypopoff/rivet2-node';
import { AsyncLocalStorage } from 'node:async_hooks';
import { prepareRuntimeLibrariesForExecution } from '../runtime-libraries/backend.js';
import { recordingMemory, type EncodedRecordingCapture } from '../routes/workflows/recording-memory.js';
import type { ChildRecordingTransfer, ExecutionCapabilities, RootCaptureTurn } from './protocol.js';
import type { EncodedSubgraphProjectRun } from '../routes/workflows/subgraph-recordings.js';
import { acquireCaptureTurn } from './capture-turn.js';
import { reportRecordingFailure } from '../routes/workflows/recording-diagnostics.js';

export type HostedRunServices = NodeCreateProcessorOptions & {
  callParent?: RunRivetWebAppActionOptions['callParent'];
  appendWorkflowEvent?: WorkflowEventSender;
  onEncodedSubgraphProjectRun?: (run: EncodedSubgraphProjectRun) => void | Promise<void>;
};
const CHILD_RECORDING_QUEUE_YIELD_MS = 2;
const ROOT_OFFER_CHARACTERS = 8192;

/** Capabilities close over this accepted run's actual providers. They never
 * resolve a repository or global "current run" from an incoming worker ID. */
export class RunServices {
  readonly #methods = new Map<string, (args: unknown[]) => unknown>();
  readonly #accepted = new Set<Promise<unknown>>();
  readonly #captureWork = new Set<Promise<unknown>>();
  readonly #datasets = new WeakMap<DatasetProvider, string>();
  readonly #runInContext = AsyncLocalStorage.snapshot();
  readonly #captures = new Map<string, EncodedRecordingCapture>();
  #rootOffer?: { turnId: string; capture: EncodedRecordingCapture };
  readonly #captureTurns = new Map<string, ReturnType<typeof acquireCaptureTurn>>();
  readonly #childRecordings = new Map<string, { captureId: string; run: ChildRecordingTransfer['run'] }>();
  #open = true;
  #captureOpen = true;
  #nextDataset = 0;
  #nextCapture = 0;
  readonly capabilities: ExecutionCapabilities;
  constructor(readonly runtime: HostedRunServices) {
    this.capabilities = {
      dataset: this.#dataset(runtime.datasetProvider!),
      health: !!runtime.llmProfileHealthStore,
      references: !!runtime.projectReferenceLoader,
      subgraphs: !!runtime.subgraphProjectLoader,
      ...(runtime.workflowEventReader ? { workflowEventReads: true } : {}),
      ...(runtime.appendWorkflowEvent ? { workflowEvents: true } : {}),
      ...(runtime.storedValueStore ? { storedValues: true } : {}),
      ...(runtime.callParent ? { parentCalls: true } : {}),
      ...(runtime.onSubgraphProjectRun || runtime.onEncodedSubgraphProjectRun
        ? {
            childRecording: {
              includeTrace: runtime.subgraphRecordingOptions?.includeTrace,
              includePartialOutputs: runtime.subgraphRecordingOptions?.includePartialOutputs,
              ...(runtime.onEncodedSubgraphProjectRun ? { encoded: true } : {}),
            },
          }
        : {}),
    };
    this.#add('runtime.prepare', prepareRuntimeLibrariesForExecution);
    const reader = runtime.workflowEventReader;
    if (reader) {
      const signal = runtime.abortSignal ?? new AbortController().signal;
      this.#add('events.query', (query: Record<string, unknown>) => reader(query, signal));
    }
    if (runtime.appendWorkflowEvent) this.#add('events.append', runtime.appendWorkflowEvent);
    this.#add('capture.begin', (createdAt?: string) => {
      if (!this.#captureOpen) throw new Error('Recording handoff owner is closed.');
      const turn = acquireCaptureTurn();
      const id = `turn.${++this.#nextCapture}`;
      this.#captureTurns.set(id, turn);
      return turn.ready.then(() => {
        if (createdAt === undefined) return id;
        // Only the active turn may hold an offer. Charge the overlap before
        // any bytes cross IPC. Under pressure keep the exact-size protocol.
        const capture = recordingMemory.offerEncodedCapture(ROOT_OFFER_CHARACTERS, createdAt);
        if (capture) this.#rootOffer = { turnId: id, capture };
        return { turnId: id, characters: capture?.characters ?? 0 } satisfies RootCaptureTurn;
      });
    });
    this.#add('capture.end', (id: string) => this.#endCaptureTurn(id));
    if (runtime.callParent) this.#add('parent.call', runtime.callParent);
    if (runtime.remoteDebugger) {
      // Worker prompts cross the debugger bridge. In-process callbacks do not cross IPC.
      const canPrompt = webAppUserInputPolicy({ remoteDebugger: runtime.remoteDebugger });
      this.#add('webApp.canPrompt', () => typeof canPrompt === 'function' && canPrompt());
    }
    if (runtime.storedValueStore) {
      this.#add('stored.get', runtime.storedValueStore.get.bind(runtime.storedValueStore));
      this.#add('stored.set', runtime.storedValueStore.set.bind(runtime.storedValueStore));
    }
    this.#add('capture.reserve', (characters: number, createdAt: string, turnId?: string) => {
      if (turnId !== undefined) this.#discardOffer(turnId);
      const capture = recordingMemory.reserveEncodedCapture(characters, createdAt);
      const id = `capture.${++this.#nextCapture}`;
      this.#captures.set(id, capture);
      return id;
    });
    this.#add('capture.accept', (id: string, serialized: string, child?: ChildRecordingTransfer) => {
      if (this.#rootOffer && this.#rootOffer.turnId === id) {
        const { capture } = this.#rootOffer;
        if (child || typeof serialized !== 'string' || serialized.length > capture.characters)
          throw new Error('Recording exceeds its root transfer offer.');
        // Swap the bounded offer for an exact lease in the same synchronous
        // step. The regular custody, abandonment and queue paths then apply.
        this.#discardOffer(id);
        this.#captures.set(id, recordingMemory.reserveEncodedCapture(serialized.length, capture.createdAt));
      }
      const capture = this.#captures.get(id);
      if (!capture) throw new Error('Recording transfer is not owned by this run.');
      if (child) {
        if (!runtime.onEncodedSubgraphProjectRun) throw new Error('Encoded child recording is not configured.');
        if (!this.#captureTurns.has(child.turnId) || this.#childRecordings.has(child.turnId))
          throw new Error('Recording handoff turn is not owned or was already used.');
        if (typeof child.run?.recordingId !== 'string' || !child.run.recordingId || child.run.recordingId.length > 256)
          throw new Error('Invalid child recording identity.');
      }
      recordingMemory.acceptEncodedCapture(capture, serialized);
      if (child) this.#childRecordings.set(child.turnId, { captureId: id, run: child.run });
    });
    const native = runtime.nativeApi;
    if (native) {
      this.#add('native.readTextFile', native.readTextFile.bind(native));
      this.#add('native.writeTextFile', native.writeTextFile.bind(native));
      this.#add('native.readdir', native.readdir.bind(native));
      this.#add('native.exec', native.exec.bind(native));
      this.#add('native.readBinaryFile', async (...args: Parameters<typeof native.readBinaryFile>) => {
        const blob = await native.readBinaryFile(...args);
        return { bytes: new Uint8Array(await blob.arrayBuffer()), type: blob.type };
      });
    }
    const references = runtime.projectReferenceLoader;
    if (references)
      this.#add('reference.load', async (...args: Parameters<typeof references.loadProject>) => {
        const project = await references.loadProject(...args);
        const provider = references.getDatasetProvider?.(project);
        return { project, dataset: provider ? this.#dataset(provider) : undefined };
      });
    const subgraphs = runtime.subgraphProjectLoader;
    if (subgraphs) {
      this.#add('subgraph.validate', async (...args: Parameters<NonNullable<typeof subgraphs.validateTarget>>) =>
        subgraphs.validateTarget?.(...args),
      );
      this.#add('subgraph.load', async (...args: Parameters<typeof subgraphs.loadTarget>) => {
        const { datasetProvider, ...resolved } = await subgraphs.loadTarget(...args);
        return { ...resolved, dataset: datasetProvider ? this.#dataset(datasetProvider) : undefined };
      });
    }
    if (!runtime.onEncodedSubgraphProjectRun && runtime.onSubgraphProjectRun) {
      this.#add('subgraph.record', async (run: Omit<SubgraphProjectRun, 'recorder'> & { recording: string }) => {
        const { recording, ...rest } = run;
        await runtime.onSubgraphProjectRun!({ ...rest, recorder: ExecutionRecorder.deserializeFromString(recording) });
      });
    }
    const health = runtime.llmProfileHealthStore;
    if (health)
      for (const name of ['begin', 'finish', 'renew', 'reset', 'list'] as const)
        this.#add(`health.${name}`, health[name].bind(health) as (...args: unknown[]) => unknown);
  }
  #add<A extends unknown[], R>(name: string, method: (...args: A) => R): void {
    this.#methods.set(name, (args) => method(...(args as A)));
  }
  #discardOffer(id: string): void {
    if (!this.#rootOffer || this.#rootOffer.turnId !== id) return;
    recordingMemory.discard(this.#rootOffer.capture);
    this.#rootOffer = undefined;
  }
  #endCaptureTurn(id: string): void {
    const turn = this.#captureTurns.get(id);
    if (!turn) throw new Error('Recording handoff turn is not owned by this run.');
    this.#discardOffer(id);
    this.#captureTurns.delete(id);
    turn.release();
    const child = this.#childRecordings.get(id);
    if (!child) return;
    this.#childRecordings.delete(id);
    const recorder = this.takeCapture(child.captureId);
    // Complete parent custody precedes acknowledgement. Queue work starts only
    // after the child copy is discarded (or physical owner settlement), without
    // waiting for the worker's event loop. Retain it through slot settlement.
    // Give ready foreground I/O a brief head start. This is background-work
    // scheduling, not a custody/settlement deadline; the parent already owns both.
    const work = new Promise<void>((resolve) => setTimeout(resolve, CHILD_RECORDING_QUEUE_YIELD_MS)).then(() =>
      this.#runInContext(async () => {
        try {
          await this.runtime.onEncodedSubgraphProjectRun!({ ...child.run, recorder });
        } catch (error) {
          recordingMemory.discard(recorder);
          reportRecordingFailure(error, {
            projectId: child.run.target?.projectId,
            graphId: child.run.graphId,
            correlationId: child.run.correlationId,
            recordingId: child.run.recordingId,
            surface: 'subgraph_project',
            phase: 'admission',
          });
          throw error;
        }
      }),
    );
    // Queue callbacks keep the run alive, but no longer own the transfer
    // turn. A slow child sink must not hold a later root turn at settlement.
    void this.#track(work, false);
  }
  #track<T>(work: Promise<T>, capture: boolean): Promise<T> {
    this.#accepted.add(work);
    if (capture) this.#captureWork.add(work);
    const settled = () => {
      this.#accepted.delete(work);
      this.#captureWork.delete(work);
    };
    void work.then(settled, settled);
    return work;
  }
  #dataset(provider: DatasetProvider): string {
    const existing = this.#datasets.get(provider);
    if (existing) return existing;
    if (!provider) throw new Error('Execution dataset provider is missing.');
    const id = `dataset.${++this.#nextDataset}`;
    this.#datasets.set(provider, id);
    for (const name of [
      'getDatasetMetadata',
      'getDatasetsForProject',
      'getDatasetData',
      'putDatasetData',
      'putDatasetRow',
      'putDatasetMetadata',
      'clearDatasetData',
      'deleteDataset',
      'knnDatasetRows',
      'exportDatasetsForProject',
    ] as const)
      this.#add(`${id}.${name}`, provider[name].bind(provider) as (...args: unknown[]) => unknown);
    return id;
  }
  invoke(method: string, args: unknown[]): Promise<unknown> {
    const capture =
      method === 'capture.begin' ||
      method === 'capture.end' ||
      method === 'capture.reserve' ||
      method === 'capture.accept' ||
      method === 'subgraph.record';
    if (!this.#open && !(capture && this.#captureOpen))
      return Promise.reject(new Error('Execution service capabilities are closed.'));
    const handler = this.#methods.get(method);
    if (!handler || !Array.isArray(args)) return Promise.reject(new Error('Unknown execution service operation.'));
    // Register before invoking, including synchronous throws and writes which
    // may commit before their acknowledgement reaches a cancelled child.
    const work = Promise.resolve().then(() => this.#runInContext(handler, args));
    return this.#track(work, capture);
  }
  close(): void {
    this.#open = false;
  }
  takeCapture(id: string): EncodedRecordingCapture {
    if ([...this.#childRecordings.values()].some((child) => child.captureId === id))
      throw new Error('A child recording capture has its own persistence owner.');
    const capture = this.#captures.get(id);
    if (!capture || capture.serialized === undefined) throw new Error('Recording transfer was not acknowledged.');
    this.#captures.delete(id);
    return capture;
  }
  /** Called after terminal receipt or confirmed physical child settlement. */
  async settle(): Promise<void> {
    this.close();
    this.#captureOpen = false;
    for (const turn of this.#captureTurns.values()) turn.cancelWaiting();
    await Promise.allSettled([...this.#captureWork]);
    // An accepted transfer can outlive its child's final release message. Its
    // bytes and metadata are already owned here; never replay or discard it as
    // an unregistered root capture after physical child loss.
    for (const id of this.#childRecordings.keys()) this.#endCaptureTurn(id);
    if (this.#rootOffer) this.#discardOffer(this.#rootOffer.turnId);
    for (const capture of this.#captures.values()) recordingMemory.discard(capture);
    this.#captures.clear();
    for (const turn of this.#captureTurns.values()) turn.release();
    this.#captureTurns.clear();
    await Promise.allSettled([...this.#accepted]);
  }
  get pending(): number {
    return this.#accepted.size;
  }
  get isOpen(): boolean {
    return this.#open;
  }
  get isCapturing(): boolean {
    return this.#captureOpen;
  }
}
