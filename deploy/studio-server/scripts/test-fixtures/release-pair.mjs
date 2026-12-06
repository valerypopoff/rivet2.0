import { fileURLToPath } from 'node:url';
import {
  createStudioServerReleaseManifest,
  promoteStudioServerReleaseManifest,
} from '../lib/studio-server-release-manifest.mjs';
const rootDir = fileURLToPath(new URL('../../../../', import.meta.url));
export function stagingReleasePair() {
  const make = (letter, predecessorRelease = null) =>
    createStudioServerReleaseManifest({
      rootDir,
      source: { repository: 'valerypopoff/rivet2.0', ref: 'refs/heads/main', sha: letter.repeat(40) },
      images: Object.fromEntries(
        ['proxy', 'web', 'api', 'executor'].map((role) => [
          role,
          { repository: `example.test/${role}`, digest: `sha256:${letter.repeat(64)}` },
        ]),
      ),
      candidateEvidence: { workflow: 'Build Images', runId: '123', runAttempt: 1 },
      predecessorRelease,
    });
  const previous = promoteStudioServerReleaseManifest(make('a'), {
    promotionEvidence: { workflow: 'Build Images', runId: '123', runAttempt: 1 },
  });
  return { previous, candidate: make('b', previous) };
}
