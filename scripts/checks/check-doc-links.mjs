import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = dirname(fileURLToPath(new URL('../../package.json', import.meta.url)));
const markdownLinkPattern = /!?\[[^\]]*]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const externalTargetPattern = /^(?:https?:|mailto:|app:|file:|#)/i;

// Keep new, non-ignored files visible during editing. An empty or ignored
// directory left by an earlier checkout cannot satisfy a link on CI.
const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
  cwd: repoRoot,
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe'],
  maxBuffer: 16 * 1024 * 1024,
})
  .split('\0')
  .filter((file) => file && existsSync(join(repoRoot, file)));

const targets = new Set(['']);
for (const file of files) {
  targets.add(file);
  for (let i = file.indexOf('/'); i !== -1; i = file.indexOf('/', i + 1)) {
    targets.add(file.slice(0, i));
  }
}

function stripFencedCodeBlocks(source) {
  return source.replace(/```[\s\S]*?```/g, '');
}

function normalizeTarget(rawTarget) {
  const withoutAnchor = rawTarget.replace(/#.*/, '');
  const unwrapped =
    withoutAnchor.startsWith('<') && withoutAnchor.endsWith('>') ? withoutAnchor.slice(1, -1) : withoutAnchor;

  try {
    return decodeURIComponent(unwrapped);
  } catch {
    return unwrapped;
  }
}

const brokenLinks = [];

for (const file of files) {
  if (!/^(?:[^/]+|developer-docs\/.+)\.md$/.test(file)) continue;
  const absoluteFile = join(repoRoot, file);
  const source = stripFencedCodeBlocks(readFileSync(absoluteFile, 'utf8'));
  const fileDir = dirname(absoluteFile);

  for (const match of source.matchAll(markdownLinkPattern)) {
    const rawTarget = match[1];
    if (!rawTarget || externalTargetPattern.test(rawTarget)) {
      continue;
    }

    const target = normalizeTarget(rawTarget);
    if (!target) {
      continue;
    }

    const absoluteTarget = resolve(fileDir, target);
    const repoPath = relative(repoRoot, absoluteTarget).split(sep).join('/');
    if (!targets.has(repoPath)) {
      brokenLinks.push(`${file}: broken local link ${rawTarget}`);
    }
  }
}

if (brokenLinks.length > 0) {
  console.error('Broken local documentation links found:');
  for (const link of brokenLinks) {
    console.error(`- ${link}`);
  }
  process.exitCode = 1;
} else {
  console.log('Local documentation links are valid.');
}
