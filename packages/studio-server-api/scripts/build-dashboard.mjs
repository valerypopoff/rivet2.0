import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

// App URLs can be served without the operator site. Bundle only the result
// viewer and its styles, and load it only for graphs that have dashboard cards.
export async function buildDashboard() {
  const { outputFiles } = await build({
    entryPoints: [
      fileURLToPath(new URL('../../studio-server-web/dashboard/workflowEventDashboardClient.tsx', import.meta.url)),
    ],
    bundle: true,
    format: 'esm',
    jsx: 'automatic',
    target: 'es2022',
    minify: true,
    define: { 'process.env.NODE_ENV': '"production"' },
    outfile: 'dashboard.js',
    write: false,
  });
  const js = outputFiles.find((file) => file.path.endsWith('.js')).text;
  const css = outputFiles.find((file) => file.path.endsWith('.css')).text;
  return (
    js +
    '\nconst style = document.createElement("style"); style.textContent = ' +
    JSON.stringify(css) +
    '; document.head.append(style);'
  );
}

if (import.meta.main) {
  const dir = new URL('../dist/studio-server-api/src/workflow-events/', import.meta.url);
  await mkdir(dir, { recursive: true });
  await writeFile(new URL('dashboard-client.js', dir), await buildDashboard());
}
