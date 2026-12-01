import { HostedExecutionSupervisor, type ExecutionReservation, type ExecutionLease } from './supervisor.js';
import { HostedExecutionCapacityError } from './capacity-error.js';
import type { ApiRuntimeProfile } from '../runtime-profile.js';
import { createIsolatedEndpointSession } from './endpoint-session.js';
import type { WorkflowEndpointSessionFactory } from '../routes/workflows/execution.js';
import type { MetricsExecutionPool } from '../metrics.js';
import { ExecutionStartupBudget } from './startup-budget.js';

export type HostedExecutionScope = 'published' | 'control';

/** One server-owned resource. Storage/settings are initialized first and remain
 * alive until both pools and their accepted service operations have settled. */
export class HostedExecutionRuntime {
  readonly #pools = new Map<HostedExecutionScope, HostedExecutionSupervisor>();
  readonly #sessions = new Map<HostedExecutionScope, WorkflowEndpointSessionFactory>();
  #ready = false;
  #closing = false;
  #preparing?: Promise<void>;
  constructor(
    private readonly profile: ApiRuntimeProfile,
    private readonly publishedWorkers: number | null | (() => number | null),
  ) {}
  readonly sessionFactory: WorkflowEndpointSessionFactory = (input, readOptions) => {
    if (!this.#ready) throw new Error('Hosted execution is not ready.');
    const session = this.#sessions.get(input.executionScope ?? 'control');
    if (!session) throw new Error('This execution scope is unavailable in the server profile.');
    return session(input, readOptions);
  };
  async prepare(): Promise<void> {
    if (this.#closing) throw new Error('Hosted execution is draining.');
    return (this.#preparing ??= this.#prepare());
  }
  async #prepare(): Promise<void> {
    try {
      const startups = new ExecutionStartupBudget();
      const workers = typeof this.publishedWorkers === 'function' ? this.publishedWorkers() : this.publishedWorkers;
      if (this.profile !== 'execution')
        this.#pools.set(
          'control',
          new HostedExecutionSupervisor({
            size: 4,
            startups,
            semiSpaceSizeMb: 8,
            metricPool: this.profile === 'combined' && workers === null ? 'shared' : 'control',
          }),
        );
      if (this.profile === 'execution' || this.profile === 'combined') {
        if (workers === null) {
          const control = this.#pools.get('control');
          if (!control) throw new Error('An execution-only process requires an explicit published concurrency limit.');
          this.#pools.set('published', control);
        } else
          this.#pools.set(
            'published',
            new HostedExecutionSupervisor({ size: workers, semiSpaceSizeMb: 8, metricPool: 'published', startups }),
          );
      }
      for (const [scope, pool] of this.#pools) this.#sessions.set(scope, createIsolatedEndpointSession(pool));
      // One initial worker per pool. Later growth shares the process-wide
      // startup budget, independently of either scope's admission limit.
      for (const pool of new Set(this.#pools.values())) await pool.prepare();
      if (typeof this.publishedWorkers === 'function') {
        const published = this.#pools.get('published');
        if (published && published !== this.#pools.get('control')) {
          for (;;) {
            const current = this.publishedWorkers();
            if (current === null) throw new Error('Published execution capacity disappeared during startup.');
            if (published.stats.target === current) break;
            await published.resize(current);
          }
        }
      }
      if (this.#closing) throw new Error('Hosted execution was drained during startup.');
      this.#ready = true;
    } catch (error) {
      try {
        await this.close();
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], 'Hosted execution startup and cleanup failed.');
      }
      throw error;
    }
  }
  checkHealth(): void {
    if (!this.#ready) throw new Error('Hosted execution is not ready.');
    for (const pool of this.#pools.values()) pool.checkHealth();
  }
  snapshot(): Array<{ pool: MetricsExecutionPool; stats: HostedExecutionSupervisor['stats'] }> {
    const shared = this.#pools.get('control') === this.#pools.get('published');
    return [...this.#pools]
      .filter(([scope]) => !shared || scope === 'control')
      .map(([scope, pool]) => ({ pool: shared ? 'shared' : scope, stats: pool.stats }));
  }
  reserve(scope: HostedExecutionScope): ExecutionReservation {
    if (!this.#ready) throw new Error('Hosted execution is not ready.');
    const pool = this.#pools.get(scope);
    if (!pool) throw new Error(`Hosted execution scope ${scope} is unavailable in this profile.`);
    return pool.reserve();
  }
  tryReserveLease(scope: HostedExecutionScope): ExecutionLease | undefined {
    if (!this.#ready) return undefined;
    const pool = this.#pools.get(scope);
    if (!pool) return undefined;
    try {
      return pool.reserveLease();
    } catch (error) {
      if (error instanceof HostedExecutionCapacityError) return undefined;
      throw error;
    }
  }
  async setPublishedLimit(value: number): Promise<void> {
    if (!this.#ready || this.#closing) return;
    const published = this.#pools.get('published');
    if (published && published !== this.#pools.get('control')) await published.resize(value);
  }
  beginDrain(): void {
    this.#closing = true;
    this.#ready = false;
    for (const pool of this.#pools.values()) pool.beginDrain();
  }
  async close(): Promise<void> {
    this.#closing = true;
    this.#ready = false;
    const results = await Promise.allSettled([...new Set(this.#pools.values())].map((pool) => pool.close()));
    const failures = results.flatMap((result) => (result.status === 'rejected' ? [result.reason as unknown] : []));
    if (failures.length) throw new AggregateError(failures, 'Hosted execution shutdown is incomplete.');
  }
}
