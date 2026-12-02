import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const api = path.join(root, 'packages/studio-server-api');
const require = createRequire(path.join(api, 'package.json'));
const { build } = require('esbuild');
const study = process.argv[3] ?? 'adaptive-pools';
if (!['adaptive-pools', 'preparation-retirement'].includes(study)) throw new Error('Unknown execution study.');
const entry = path.join(api, `src/scripts/hosted-isolation/${study}.ts`);
const output = process.argv[2];
if (!output) throw new Error('Supply the qualification bundle output path.');
await build({
  entryPoints: [entry],
  outfile: path.resolve(output),
  bundle: true,
  platform: 'node',
  format: 'esm',
  packages: 'external',
  plugins: [
    {
      name: 'use-tested-image-runtime',
      setup(builder) {
        builder.onResolve({ filter: /^\./ }, (args) => {
          if (!args.importer) return;
          const resolved = path.resolve(path.dirname(args.importer), args.path).replace(/\.js$/, '.ts');
          const relative = path.relative(path.join(api, 'src'), resolved).replaceAll('\\', '/');
          if (relative.startsWith('../')) return;
          // Only fixtures are bundled. Execution, routes, settings, storage and
          // recording implementations must come from the selected Linux image.
          if (
            relative.startsWith('tests/helpers/') ||
            relative === 'scripts/hosted-isolation/fixtures.ts' ||
            relative === 'hosted-execution/startup-budget.ts'
          )
            return;
          return {
            path: `/app/packages/studio-server-api/dist/studio-server-api/src/${relative.replace(/\.ts$/, '.js')}`,
            external: true,
          };
        });
      },
    },
  ],
});
