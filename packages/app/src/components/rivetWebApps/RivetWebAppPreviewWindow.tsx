import { type FC, useEffect, useRef, useState } from 'react';
import type { GraphProgress, UiComponentId, UiGraph } from '@valerypopoff/rivet2-core';
import { RivetWebAppRenderer, type RivetWebAppActionResult } from './RivetWebAppRenderer.js';
import { RIVET_WEB_APP_PREVIEW_PARAM, RIVET_WEB_APP_PREVIEW_STORAGE_PREFIX } from './rivetWebAppPreviewContract.js';

export { RIVET_WEB_APP_PREVIEW_PARAM, RIVET_WEB_APP_PREVIEW_STORAGE_PREFIX } from './rivetWebAppPreviewContract.js';

type PreviewPayload = {
  uiGraph: UiGraph;
};

type PreviewActionRequest =
  | {
      componentId: UiComponentId;
      requestId: string;
      state: Record<string, unknown>;
      type: 'runAction';
    }
  | {
      requestId: string;
      type: 'cancelAction';
    }
  | {
      requestId: string;
      type: 'requestPayload';
    };

type PreviewActionResponse =
  | {
      progress: GraphProgress;
      requestId: string;
      type: 'actionProgress';
    }
  | {
      requestId: string;
      result: Pick<RivetWebAppActionResult, 'statePatch' | 'responseTrace'>;
      type: 'actionResult';
    }
  | {
      error: string;
      requestId: string;
      type: 'actionError';
    }
  | {
      payload: PreviewPayload;
      requestId: string;
      type: 'previewPayload';
    }
  | {
      error: string;
      requestId: string;
      type: 'previewPayloadError';
    };

export function isRivetWebAppPreviewWindow(): boolean {
  return new URLSearchParams(window.location.search).has(RIVET_WEB_APP_PREVIEW_PARAM);
}

export function createRivetWebAppPreviewUrl(token: string): string {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set(RIVET_WEB_APP_PREVIEW_PARAM, token);
  return url.toString();
}

export function writeRivetWebAppPreviewPayload(token: string, payload: PreviewPayload): void {
  try {
    localStorage.setItem(`${RIVET_WEB_APP_PREVIEW_STORAGE_PREFIX}${token}`, JSON.stringify(payload));
  } catch {
    // The preview requests the same payload over BroadcastChannel below when
    // this webview cannot access browser storage.
  }
}

export function clearRivetWebAppPreviewPayload(token: string): void {
  try {
    localStorage.removeItem(`${RIVET_WEB_APP_PREVIEW_STORAGE_PREFIX}${token}`);
  } catch {
    // The temporary payload is already inaccessible and expires with its token.
  }
}

export const RivetWebAppPreviewWindow: FC = () => {
  const token = new URLSearchParams(window.location.search).get(RIVET_WEB_APP_PREVIEW_PARAM);
  const [error, setError] = useState<string | undefined>();
  const [payload, setPayload] = useState<PreviewPayload | undefined>();
  const connection = useRef<{ channel: BroadcastChannel; signal: AbortSignal }>();

  useEffect(() => {
    if (!token) return;
    const channel = new BroadcastChannel(`${RIVET_WEB_APP_PREVIEW_STORAGE_PREFIX}${token}`);
    const lifetime = new AbortController();
    connection.current = { channel, signal: lifetime.signal };
    let timeoutId: ReturnType<typeof globalThis.setTimeout> | undefined;
    let removePayloadListener = () => {};
    const applyPayload = (nextPayload: PreviewPayload) => {
      document.title = nextPayload.uiGraph.name;
      setPayload(nextPayload);
      setError(undefined);
    };

    let storedPayload: string | null = null;
    try {
      storedPayload = localStorage.getItem(`${RIVET_WEB_APP_PREVIEW_STORAGE_PREFIX}${token}`);
    } catch {
      // Fall through to the parent-window payload request.
    }

    if (!storedPayload) {
      const requestId = crypto.randomUUID();
      const handlePayloadMessage = (event: MessageEvent<PreviewActionResponse>) => {
        if (event.data.requestId !== requestId) return;
        if (event.data.type !== 'previewPayload' && event.data.type !== 'previewPayloadError') return;
        removePayloadListener();

        if (event.data.type === 'previewPayload') {
          applyPayload(event.data.payload);
        } else {
          setError(event.data.error);
        }
      };

      removePayloadListener = () => {
        if (timeoutId) {
          globalThis.clearTimeout(timeoutId);
          timeoutId = undefined;
        }

        channel.removeEventListener('message', handlePayloadMessage);
      };

      channel.addEventListener('message', handlePayloadMessage);
      channel.postMessage({ requestId, type: 'requestPayload' } satisfies PreviewActionRequest);

      timeoutId = globalThis.setTimeout(() => {
        removePayloadListener();
        setError('Rivet web app preview payload is missing.');
      }, 5000);
    } else {
      try {
        applyPayload(JSON.parse(storedPayload) as PreviewPayload);
      } catch {
        setError('Failed to load Rivet web app preview.');
      }
    }

    return () => {
      // React can unmount the window before the renderer aborts its actions.
      // Send pending cancellations while this channel is still open.
      connection.current = undefined;
      lifetime.abort();
      removePayloadListener();
      channel.close();
    };
  }, [token]);

  const runAction = (
    componentId: UiComponentId,
    state: Record<string, unknown>,
    actionSignal: AbortSignal,
    onProgress: (progress: GraphProgress) => void,
  ): Promise<RivetWebAppActionResult> => {
    if (!connection.current) return Promise.reject(new Error('Preview channel is not available.'));
    const { channel, signal } = connection.current;
    const abortSignal = AbortSignal.any([signal, actionSignal]);
    const requestId = crypto.randomUUID();
    const request: PreviewActionRequest = { componentId, requestId, state, type: 'runAction' };

    return new Promise((resolve, reject) => {
      const cleanup = () => {
        channel.removeEventListener('message', handleMessage);
        abortSignal.removeEventListener('abort', handleAbort);
      };
      const handleMessage = (event: MessageEvent<PreviewActionResponse>) => {
        if (event.data.requestId !== requestId) {
          return;
        }

        if (event.data.type === 'actionProgress') {
          onProgress(event.data.progress);
          return;
        }

        if (event.data.type !== 'actionResult' && event.data.type !== 'actionError') return;
        cleanup();
        if (event.data.type === 'actionResult') resolve(event.data.result);
        else reject(new Error(event.data.error));
      };
      const handleAbort = () => {
        cleanup();
        try {
          channel.postMessage({ requestId, type: 'cancelAction' } satisfies PreviewActionRequest);
        } catch {
          // The preview channel may already be closed while the window is unloading.
        }
        reject(abortSignal.reason ?? new DOMException('The web app action was aborted.', 'AbortError'));
      };

      abortSignal.throwIfAborted();
      channel.addEventListener('message', handleMessage);
      abortSignal.addEventListener('abort', handleAbort, { once: true });
      try {
        channel.postMessage(request);
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  };

  if (error) {
    return <div>{error}</div>;
  }

  if (!payload) {
    return <div>Loading Rivet web app preview...</div>;
  }

  return <RivetWebAppRenderer parentOwnsStorage uiGraph={payload.uiGraph} onRunAction={runAction} />;
};

export type { PreviewActionRequest, PreviewActionResponse };
