import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyBrowserRecordings } from './qualification/fixture-recordings.mjs';

test('browser recording proof waits only for visibility, reads both actual artifacts within the same budget, and rejects bad terminal output', async () => {
  const recordings = [1, 2].map((i) => ({
    status: i === 1 ? 202 : 201,
    body: { projectId: 'project', status: 'succeeded', executionIdentity: { correlationId: `run-${i}` } },
    result: { recordingId: `recording-${i}`, availability: i === 1 ? 'pending' : 'available' },
  }));
  const outputs = [{ result: { type: 'string', value: 'original' } }, { result: { type: 'string', value: 'edited' } }];
  for (const failure of [null, 'output', 'duplicate-terminal', 'error', 'identity']) {
    let pages = 0,
      waits = 0;
    const reads = [];
    const proof = verifyBrowserRecordings(
      {
        async requestWorkflow(base, url, options) {
          assert.equal(base, 'http://fixture');
          assert.equal(options.timeoutMs, 1234);
          assert.equal(options.method, undefined, 'No execution or write may be replayed');
          reads.push(url);
          if (url.includes('/runs?')) {
            pages++;
            return {
              workflowId: 'project',
              hasMore: false,
              totalRuns: 2,
              runs:
                pages === 1
                  ? []
                  : recordings.map((r) => ({
                      workflowId: 'project',
                      status: 'succeeded',
                      executionIdentity: r.body.executionIdentity,
                      id: failure === 'identity' ? 'wrong' : r.result.recordingId,
                      recordingUncompressedBytes: 100,
                      evidence: { availability: pages === 2 ? 'pending' : 'available' },
                    })),
            };
          }
          const index = url.endsWith('recording-1/recording') ? 0 : 1;
          const events = [
            { type: 'done', data: { results: failure === 'output' ? outputs[1 - index] : outputs[index] } },
          ];
          if (failure === 'duplicate-terminal') events.push(events[0]);
          if (failure === 'error') events.push({ type: 'error' });
          return events;
        },
      },
      'http://fixture',
      recordings,
      outputs,
      (events) => events,
      async (_label, check) => {
        waits++;
        for (let attempt = 0; attempt < 3; attempt++) if (await check(() => 1234)) return;
        assert.fail('The read-back exceeded its bounded attempts');
      },
    );
    if (failure) await assert.rejects(proof);
    else {
      assert.deepEqual(await proof, ['recording-1', 'recording-2']);
      assert.equal(pages, 3);
      assert.equal(reads.length, 5);
    }
    assert.equal(waits, 1, 'Artifact reads must not start a new clock');
  }
});
