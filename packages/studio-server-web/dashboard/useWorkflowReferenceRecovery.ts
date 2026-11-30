import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  WorkflowProjectItem,
  WorkflowReferenceOverview,
  WorkflowReferenceRecoveryScope,
} from '../../studio-server-shared/workflow-types';
import { recoverWorkflowReferences } from './workflowApi';
import {
  cacheReferenceRecovery,
  currentRecoverySources,
  referenceRecoveryBinding,
  referenceRecoveryScopeKey,
  hasMismatchedReferenceRevision,
  mergeReferenceRecovery,
  type ReferenceRecoveryCache,
} from './workflowReferenceRecovery';

export function useWorkflowReferenceRecovery(options: {
  scope?: WorkflowReferenceRecoveryScope;
  overview?: WorkflowReferenceOverview | null;
  checking: boolean;
  needed: boolean;
  projects: WorkflowProjectItem[];
  cache: ReferenceRecoveryCache;
  refresh(): void;
}) {
  const latest = useRef(options);
  latest.current = options;
  const key = options.scope ? referenceRecoveryScopeKey(options.scope) : '';
  const attempted = useRef(new Set<string>());
  const refreshedMismatches = useRef(new Set<string>());
  const request = useRef<AbortController>();
  const sequence = useRef(0);
  const [state, setState] = useState({ checking: false, key: '', error: '' });
  const cancel = useCallback(() => {
    request.current?.abort();
    request.current = undefined;
    sequence.current++;
    setState((previous) => (previous.checking ? { ...previous, checking: false } : previous));
  }, []);
  const start = useCallback(() => {
    const o = latest.current;
    if (
      !o.scope ||
      o.checking ||
      o.overview?.referenceRecovery?.protocol !== 1 ||
      !o.overview.referenceRecovery.available ||
      request.current
    )
      return;
    const scopeKey = referenceRecoveryScopeKey(o.scope);
    attempted.current.add(scopeKey);
    const binding = referenceRecoveryBinding(o.overview, o.projects);
    const controller = new AbortController();
    const generation = ++sequence.current;
    request.current = controller;
    setState({ checking: true, key: scopeKey, error: '' });
    const watchdog = setTimeout(() => controller.abort(), 25_000);
    let refreshRequired = true;
    void recoverWorkflowReferences(o.scope, controller.signal)
      .then((response) => {
        refreshRequired = response.status !== 'busy' && response.status !== 'cooldown';
        if (
          sequence.current !== generation ||
          controller.signal.aborted ||
          referenceRecoveryScopeKey(response.scope) !== scopeKey
        )
          return;
        cacheReferenceRecovery(
          o.cache,
          scopeKey,
          mergeReferenceRecovery(response, o.cache.get(scopeKey), binding, latest.current.projects),
        );
      })
      .catch(() => {
        if (sequence.current === generation)
          setState({
            checking: false,
            key: scopeKey,
            error: 'Reference checking could not finish. The known results are still shown.',
          });
      })
      .finally(() => {
        clearTimeout(watchdog);
        if (refreshRequired) latest.current.refresh();
        if (sequence.current !== generation) return;
        request.current = undefined;
        setState((previous) => ({ ...previous, checking: false }));
        // A lost acknowledgement can still follow a committed repair. Refresh once;
        // never replay the POST or infer rollback from a cancelled response.
      });
  }, []);
  useEffect(() => () => cancel(), [key, cancel]);
  useEffect(() => {
    if (!key || options.checking || !options.needed || !options.overview || attempted.current.has(key)) return;
    if (
      options.scope &&
      hasMismatchedReferenceRevision(options.overview, options.projects, options.scope) &&
      !refreshedMismatches.current.has(key)
    ) {
      refreshedMismatches.current.add(key);
      options.refresh();
      return;
    }
    const cached = options.cache.get(key);
    const binding = referenceRecoveryBinding(options.overview, options.projects);
    if (currentRecoverySources(cached, binding, options.projects).length) {
      attempted.current.add(key);
      return;
    }
    start();
  }, [key, options.checking, options.needed, options.overview, options.projects, options.cache, start]);
  const cached = options.cache.get(key);
  const binding = referenceRecoveryBinding(options.overview, options.projects);
  const sources = useMemo(
    () => currentRecoverySources(cached, binding, options.projects),
    [
      cached?.response.sources,
      cached?.response.status === 'changed',
      cached?.binding,
      cached?.expires,
      binding,
      options.projects,
    ],
  );
  return {
    sources,
    cancel,
    checkAgain: start,
    checking: state.key === key && state.checking,
    refreshMetadata: options.refresh,
    metadataUnavailable: !options.overview && !options.checking,
    error: state.key === key ? state.error : '',
    status: cached?.response.status,
    remaining: cached?.response.remaining,
    available:
      options.overview?.referenceRecovery?.protocol === 1 && options.overview.referenceRecovery.available === true,
    unavailabilityReason: options.overview?.referenceRecovery?.reason,
  };
}
