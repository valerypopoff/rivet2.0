import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import test from 'node:test';

const scriptPath = resolve(import.meta.dirname, 'check-rust-audit-exceptions.mjs');

function runPolicy(exceptions, auditConfig, auditReport, { lockfile = '', now } = {}) {
  const directory = mkdtempSync(resolve(tmpdir(), 'rivet-rust-audit-'));
  const exceptionsPath = resolve(directory, 'exceptions.json');
  const auditConfigPath = resolve(directory, 'audit.toml');
  const auditReportPath = resolve(directory, 'audit.json');
  const lockfilePath = resolve(directory, 'Cargo.lock');
  try {
    writeFileSync(exceptionsPath, JSON.stringify(exceptions));
    writeFileSync(auditConfigPath, auditConfig);
    writeFileSync(auditReportPath, JSON.stringify(auditReport));
    writeFileSync(lockfilePath, lockfile);
    const arguments_ = [
      scriptPath,
      '--exceptions',
      exceptionsPath,
      '--audit-config',
      auditConfigPath,
      '--audit-report',
      auditReportPath,
      '--lockfile',
      lockfilePath,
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

function reviewedZipLockfile({ zipVersion = '0.6.6', tauriVersion = '1.8.3', extra = '' } = {}) {
  return `version = 3

[[package]]
name = "zip"
version = "${zipVersion}"
source = "registry+https://github.com/rust-lang/crates.io-index"
checksum = "760394e246e4c28189f19d488c058bf16f564016aefac5d32bb1f3b51d5e9261"

[[package]]
name = "tauri"
version = "${tauriVersion}"
source = "registry+https://github.com/rust-lang/crates.io-index"
checksum = "3ae1f57c291a6ab8e1d2e6b8ad0a35ff769c9925deb8a89de85425ff08762d0c"
dependencies = [
 "zip",
]
${extra}`;
}

function reviewedH2Lockfile() {
  return `version = 3

[[package]]
name = "tauri"
version = "1.8.3"
source = "registry+https://github.com/rust-lang/crates.io-index"
checksum = "3ae1f57c291a6ab8e1d2e6b8ad0a35ff769c9925deb8a89de85425ff08762d0c"
dependencies = ["reqwest"]

[[package]]
name = "h2"
version = "0.3.27"
source = "registry+https://github.com/rust-lang/crates.io-index"
checksum = "0beca50380b1fc32983fc1cb4587bfa4bb9e78fc259aad4a0032d2080309222d"

[[package]]
name = "hyper"
version = "0.14.32"
source = "registry+https://github.com/rust-lang/crates.io-index"
checksum = "41dfc780fdec9373c01bae43289ea34c972e40ee3c9f6b3c8801a35f35586ce7"
dependencies = ["h2"]

[[package]]
name = "hyper-tls"
version = "0.5.0"
source = "registry+https://github.com/rust-lang/crates.io-index"
checksum = "d6183ddfa99b85da61a140bea0efc93fdf56ceaa041b37d553518030827f9905"
dependencies = ["hyper"]

[[package]]
name = "reqwest"
version = "0.11.27"
source = "registry+https://github.com/rust-lang/crates.io-index"
checksum = "dd67538700a17451e7cba03ac727fb961abb7607553461627b97de0b89cf4a62"
dependencies = ["h2", "hyper", "hyper-tls"]
`;
}

function checkScopedScenario(scenario, packageName, version, scopePattern) {
  const policy = exception();
  policy.exceptions[0].packages = [packageName];
  const report = auditReport('RUSTSEC-2099-0001', packageName);
  report.vulnerabilities.list[0].package.version =
    scenario.reportVersion === undefined ? version : scenario.reportVersion;
  const result = runPolicy(policy, '[advisories]\nignore = ["RUSTSEC-2099-0001"]\n', report, {
    lockfile: scenario.lockfile,
  });
  assert.equal(result.status, scenario.status, result.stderr);
  if (scenario.status !== 0) assert.match(result.stderr, scopePattern);
}

for (const scenario of [
  { name: 'accepts the reviewed h2 HTTP chain', lockfile: reviewedH2Lockfile(), status: 0 },
  {
    name: 'accepts generated CRLF h2 lockfiles',
    lockfile: reviewedH2Lockfile().replaceAll('\n', '\r\n'),
    status: 0,
  },
  {
    name: 'rejects a changed h2 identity even when the advisory still matches',
    lockfile: reviewedH2Lockfile().replace('0.3.27', '0.3.26'),
    reportVersion: '0.3.26',
    status: 1,
  },
  { name: 'rejects a changed h2 checksum', lockfile: reviewedH2Lockfile().replace('0beca503', '00000000'), status: 1 },
  {
    name: 'rejects a changed HTTP client identity',
    lockfile: reviewedH2Lockfile().replace('0.11.27', '0.11.26'),
    status: 1,
  },
  {
    name: 'rejects a changed TLS consumer identity',
    lockfile: reviewedH2Lockfile().replace('d6183ddf', '00000000'),
    status: 1,
  },
  {
    name: 'rejects a changed h2 report version',
    lockfile: reviewedH2Lockfile(),
    reportVersion: '0.3.26',
    status: 1,
  },
  {
    name: 'rejects a missing h2 report version',
    lockfile: reviewedH2Lockfile(),
    reportVersion: null,
    status: 1,
  },
  ...['h2', 'hyper', 'hyper-tls', 'reqwest'].map((dependency) => ({
    name: `rejects an unreviewed ${dependency} consumer`,
    lockfile: `${reviewedH2Lockfile()}\n[[package]]\nname = "other"\nversion = "1.0.0"\ndependencies = ["${dependency}"]\n`,
    status: 1,
  })),
]) {
  test(scenario.name, () => {
    checkScopedScenario(scenario, 'h2', '0.3.27', /reviewed h2 scope/);
  });
}

for (const scenario of [
  { name: 'accepts only the reviewed ZIP identities and consumer', lockfile: reviewedZipLockfile(), status: 0 },
  { name: 'accepts generated CRLF lockfiles', lockfile: reviewedZipLockfile().replaceAll('\n', '\r\n'), status: 0 },
  { name: 'rejects a changed ZIP version', lockfile: reviewedZipLockfile({ zipVersion: '0.6.7' }), status: 1 },
  { name: 'rejects a changed Tauri version', lockfile: reviewedZipLockfile({ tauriVersion: '1.8.4' }), status: 1 },
  { name: 'rejects a changed checksum', lockfile: reviewedZipLockfile().replace('760394e2', '00000000'), status: 1 },
  {
    name: 'rejects a changed consumer checksum',
    lockfile: reviewedZipLockfile().replace('3ae1f57c', '00000000'),
    status: 1,
  },
  { name: 'rejects a non-registry source', lockfile: reviewedZipLockfile().replaceAll('registry+', 'git+'), status: 1 },
  { name: 'rejects an absent ZIP dependency', lockfile: '', status: 1 },
  {
    name: 'rejects a new direct or transitive ZIP consumer',
    lockfile: reviewedZipLockfile({
      extra: '\n[[package]]\nname = "other"\nversion = "1.0.0"\ndependencies = [\n "zip 0.6.6",\n]\n',
    }),
    status: 1,
  },
  {
    name: 'rejects another ZIP version alongside the reviewed one',
    lockfile: reviewedZipLockfile({ extra: '\n[[package]]\nname = "zip"\nversion = "9.0.0"\n' }),
    status: 1,
  },
  {
    name: 'rejects an audit finding for a different ZIP version',
    lockfile: reviewedZipLockfile(),
    reportVersion: '8.0.0',
    status: 1,
  },
  {
    name: 'rejects an audit finding with a missing ZIP version',
    lockfile: reviewedZipLockfile(),
    reportVersion: null,
    status: 1,
  },
]) {
  test(scenario.name, () => {
    checkScopedScenario(scenario, 'zip', '0.6.6', /reviewed (ZIP scope|zip 0\.6\.6)/);
  });
}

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
