import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import test from 'node:test';

const scriptPath = resolve(import.meta.dirname, 'check-rust-audit-exceptions.mjs');

function runPolicy(exceptions, auditConfig, auditReport, { now } = {}) {
  const directory = mkdtempSync(resolve(tmpdir(), 'rivet-rust-audit-'));
  const exceptionsPath = resolve(directory, 'exceptions.json');
  const auditConfigPath = resolve(directory, 'audit.toml');
  const auditReportPath = resolve(directory, 'audit.json');
  try {
    writeFileSync(exceptionsPath, JSON.stringify(exceptions));
    writeFileSync(auditConfigPath, auditConfig);
    writeFileSync(auditReportPath, JSON.stringify(auditReport));
    const arguments_ = [
      scriptPath,
      '--exceptions',
      exceptionsPath,
      '--audit-config',
      auditConfigPath,
      '--audit-report',
      auditReportPath,
    ];
    if (now) {
      const clockPath = resolve(directory, 'clock.cjs');
      writeFileSync(
        clockPath,
        `const NativeDate = Date;
const timestamp = NativeDate.parse(${JSON.stringify(now)});
globalThis.Date = class extends NativeDate {
  constructor(...args) { super(...(args.length ? args : [timestamp])); }
  static now() { return timestamp; }
};
`,
      );
      arguments_.unshift('--require', clockPath);
    }
    return spawnSync(process.execPath, arguments_, { encoding: 'utf8' });
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
}

function exception(id = 'RUSTSEC-2099-0001', expires = '2099-01-01') {
  return {
    version: 1,
    exceptions: [
      {
        advisoryId: id,
        packages: ['fixture-package'],
        expires,
        owner: 'Test owner',
        reason: 'Fixture exception.',
        scope: 'Fixture only.',
      },
    ],
  };
}

function auditReport(id = 'RUSTSEC-2099-0001', packageName = 'fixture-package') {
  return {
    settings: { target_arch: [], target_os: [], severity: null, ignore: [] },
    vulnerabilities: {
      found: true,
      count: 1,
      list: [
        {
          advisory: { id },
          package: { name: packageName },
        },
      ],
    },
  };
}

for (const scenario of [
  ...['target_arch', 'target_os', 'ignore'].map((setting) => ({
    name: `rejects an audit report with nonempty ${setting}`,
    change: (report) => {
      report.settings[setting] = ['filtered'];
    },
    error: /must be unfiltered/,
  })),
  {
    name: 'rejects an audit report with a severity filter',
    change: (report) => {
      report.settings.severity = 'high';
    },
    error: /must be unfiltered/,
  },
  {
    name: 'rejects an audit report without scan settings',
    change: (report) => {
      delete report.settings;
    },
    error: /must be unfiltered/,
  },
  {
    name: 'rejects a report missing a filter declaration',
    change: (report) => {
      delete report.settings.ignore;
    },
    error: /must be unfiltered/,
  },
  {
    name: 'rejects a report whose count exceeds its finding list',
    change: (report) => {
      report.vulnerabilities.count = 2;
    },
    error: /summary does not match/,
  },
  {
    name: 'rejects a report claiming no vulnerabilities while listing a finding',
    change: (report) => {
      report.vulnerabilities.found = false;
    },
    error: /summary does not match/,
  },
  {
    name: 'rejects a report without a finding count',
    change: (report) => {
      delete report.vulnerabilities.count;
    },
    error: /summary does not match/,
  },
]) {
  test(scenario.name, () => {
    const report = auditReport();
    scenario.change(report);
    const result = runPolicy(exception(), '[advisories]\nignore = ["RUSTSEC-2099-0001"]\n', report);
    assert.equal(result.status, 1);
    assert.match(result.stderr, scenario.error);
  });
}

test('accepts a current exception that matches audit.toml', () => {
  const result = runPolicy(exception(), '[advisories]\nignore = ["RUSTSEC-2099-0001"]\n', auditReport());
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /valid and current/);
});

test('accepts an unfiltered empty report with no exceptions', () => {
  const result = runPolicy({ version: 1, exceptions: [] }, '[advisories]\nignore = []\n', {
    ...auditReport(),
    vulnerabilities: { found: false, count: 0, list: [] },
  });
  assert.equal(result.status, 0, result.stderr);
});

test('ignores quoted advisory IDs and apostrophes inside TOML comments', () => {
  const result = runPolicy(
    exception(),
    `[advisories]
ignore = [
  # Tauri's dependency is reviewed; "RUSTSEC-2099-9999" is only a comment.
  'RUSTSEC-2099-0001', # "RUSTSEC-2099-9998"
]
`,
    auditReport(),
  );
  assert.equal(result.status, 0, result.stderr);
});

test('rejects an ignored advisory without a documented exception', () => {
  const result = runPolicy(exception(), '[advisories]\nignore = ["RUSTSEC-2099-9999"]\n', auditReport());
  assert.equal(result.status, 1);
  assert.match(result.stderr, /without a documented exception/);
});

test('rejects a Rust exception that no longer appears in the unfiltered audit', () => {
  const result = runPolicy(exception(), '[advisories]\nignore = ["RUSTSEC-2099-0001"]\n', {
    ...auditReport(),
    vulnerabilities: { found: false, count: 0, list: [] },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /stale Rust audit exception/);
});

test('rejects an impossible exception expiry date', () => {
  const result = runPolicy(
    exception('RUSTSEC-2099-0001', '2099-02-30'),
    '[advisories]\nignore = ["RUSTSEC-2099-0001"]\n',
    auditReport(),
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Invalid Rust audit exception expiry date/);
});

test('rejects an expired exception even when its finding still matches', () => {
  const result = runPolicy(
    exception('RUSTSEC-2099-0001', '2000-01-01'),
    '[advisories]\nignore = ["RUSTSEC-2099-0001"]\n',
    auditReport(),
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /expired on 2000-01-01/);
});

for (const scenario of [
  { name: 'includes the final UTC millisecond of the expiry date', now: '2026-12-07T23:59:59.999Z', status: 0 },
  { name: 'rejects at the next UTC midnight', now: '2026-12-08T00:00:00.000Z', status: 1 },
  { name: 'uses the same cutoff at 04:00 Tbilisi', now: '2026-12-08T04:00:00.000+04:00', status: 1 },
]) {
  test(scenario.name, () => {
    const result = runPolicy(
      exception('RUSTSEC-2099-0001', '2026-12-07'),
      '[advisories]\nignore = ["RUSTSEC-2099-0001"]\n',
      auditReport(),
      { now: scenario.now },
    );
    assert.equal(result.status, scenario.status, result.stderr);
    if (scenario.status !== 0) assert.match(result.stderr, /expired on 2026-12-07/);
  });
}

test('rejects a new advisory alongside an otherwise valid reviewed finding', () => {
  const report = auditReport();
  report.vulnerabilities.list.push(...auditReport('RUSTSEC-2099-0002').vulnerabilities.list);
  report.vulnerabilities.count = report.vulnerabilities.list.length;
  const result = runPolicy(exception(), '[advisories]\nignore = ["RUSTSEC-2099-0001"]\n', report);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /RUSTSEC-2099-0002:fixture-package is an unreviewed Rust vulnerability/);
});
