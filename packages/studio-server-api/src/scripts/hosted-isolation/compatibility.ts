import { isolationFixture } from './fixtures.js';
import { PrototypePool } from './pool.js';
import { PrototypeProcess } from './process-pool.js';
import { runPrototypeRoot } from './runtime.js';
import type { GraphId } from '@valerypopoff/rivet2-node';
import type { PrototypeEvent } from './protocol.js';

// Existing exposed process operations. Real mutations use disposable files
// and restore the caller's directory and mask even when an assertion fails.
const cases = [
  { name: 'plain Code', code: 'return { result: { type: "number", value: 42 } };' },
  { name: 'process.cwd', code: 'return { result: { type: "string", value: process.cwd() } };' },
  {
    name: 'process.chdir current directory',
    code: 'try { process.chdir(process.cwd()); return { result: { type: "boolean", value: true } }; } catch (error) { return { result: { type: "any", value: { code: error.code, message: error.message } } }; }',
  },
  {
    name: 'process.umask current mask',
    code: 'try { process.umask(process.umask()); return { result: { type: "boolean", value: true } }; } catch (error) { return { result: { type: "any", value: { code: error.code, message: error.message } } }; }',
  },
  {
    name: 'relative filesystem after chdir and umask',
    code: `const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
      const previous = process.cwd(), mask = process.umask();
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rivet-isolation-compat-'));
      let moved = false, masked = false;
      try {
        process.chdir(directory);
        moved = true;
        process.umask(0o027);
        masked = true;
        fs.writeFileSync('fixture.txt', 'fixture');
        return { result: { type: 'any', value: {
          relativeRead: fs.readFileSync('fixture.txt', 'utf8'),
          directoryMatches: process.cwd() === fs.realpathSync(directory),
          mode: fs.statSync('fixture.txt').mode & 0o777,
        } } };
      } finally {
        try { if (moved) process.chdir(previous); }
        finally {
          try { if (masked) process.umask(mask); }
          finally {
            if (path.dirname(path.resolve(directory)) !== path.resolve(os.tmpdir())) throw new Error('Unexpected fixture directory');
            fs.rmSync(directory, { recursive: true });
          }
        }
      }`,
  },
];
const projects = cases.map((entry, index) => isolationFixture(entry.code, 1, `compatibility-${index}` as GraphId));
const definition = {
  project: {
    ...projects[0]!,
    graphs: Object.assign({}, ...projects.map((project) => project.graphs)),
  },
  projectPath: '/local-prototype/compatibility.rivet-project',
  runtimeLibrariesRoot: '/local-prototype/no-libraries',
  executionEnvironment: {},
};
const runtime = process.argv.find((arg) => arg.startsWith('--runtime='))?.slice('--runtime='.length) ?? 'thread';
if (runtime !== 'thread' && runtime !== 'process') throw new Error('Use --runtime=thread or --runtime=process.');
const pool =
  runtime === 'process'
    ? new PrototypeProcess(definition)
    : new PrototypePool(definition, { size: 1, lifecycle: 'reuse', youngGenerationSizeMb: 8 });
let compatible = true;
try {
  await pool.prepare();
  for (let index = 0; index < cases.length; index++) {
    const request = { graph: `compatibility-${index}` as GraphId };
    let directJson: string | undefined;
    let isolatedJson: string | undefined;
    const observe = (set: (json: string | undefined) => void) => (event: PrototypeEvent) => {
      if (event.kind === 'foreground') set(event.json);
    };
    const direct = await runPrototypeRoot(
      definition,
      request,
      new AbortController().signal,
      observe((json) => {
        directJson = json;
      }),
    );
    const isolated = await pool.run(request, {
      onEvent: observe((json) => {
        isolatedJson = json;
      }),
    });
    const same = direct.status === 'succeeded' && isolated.status === direct.status && directJson === isolatedJson;
    compatible &&= same;
    console.log(
      JSON.stringify({
        check: cases[index]!.name,
        compatible: same,
        direct: { status: direct.status, json: directJson, error: direct.failure?.message },
        isolated: { status: isolated.status, json: isolatedJson, error: isolated.failure?.message },
      }),
    );
  }
} finally {
  await pool.close();
}
console.log(
  JSON.stringify({
    stage: 'result',
    node: process.version,
    runtime,
    compatible,
    scope: 'within-root fixtures only; process-global and reuse contract remain unqualified',
    productionQualified: false,
  }),
);
if (!compatible) process.exitCode = 1;
