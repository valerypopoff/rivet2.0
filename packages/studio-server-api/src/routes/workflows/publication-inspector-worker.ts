import { parentPort } from 'node:worker_threads';
import { inspectPublicationContents } from './publication-inspection.js';

parentPort!.on(
  'message',
  ({ id, contents, datasetsContents }: { id: number; contents: string; datasetsContents?: string | null }) => {
    try {
      parentPort!.postMessage({ id, value: inspectPublicationContents(contents, datasetsContents) });
    } catch {
      parentPort!.postMessage({ id, error: 'The project artifact could not be inspected.' });
    }
  },
);
