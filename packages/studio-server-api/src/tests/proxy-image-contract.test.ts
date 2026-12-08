import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

import { cleanupProxyDnsFixture } from '../../../../deploy/studio-server/scripts/fixtures/proxy-dns-cleanup.mjs';
import { extractBracedBlock, readRepoFile, readRepoJson, repoRoot } from './helpers/repo-contract-helpers.js';

const proxyTemplatePaths = [
  'deploy/studio-server/images/proxy/default.conf.template',
  'deploy/studio-server/compose/nginx/default.conf.template',
  'deploy/studio-server/compose/nginx/default.dev.conf.template',
] as const;

void test('proxy client keepalive outlives GKE pooling and bounds graceful reload protection', () => {
  const config = readRepoFile('deploy/studio-server/images/proxy/nginx.conf');
  const idle = /^\s*keepalive_timeout\s+(\d+)s;/m.exec(config);
  const minimum = /^\s*keepalive_min_timeout\s+(\d+)s;/m.exec(config);
  assert.ok(idle && Number(idle[1]) > 600, 'Nginx idle keepalive must exceed the GKE backend pool timeout');
  assert.ok(
    minimum && Number(minimum[1]) > 0 && Number(minimum[1]) <= 10,
    'Protect queued POSTs during reload without a long worker-shutdown delay',
  );
});

function readProxyTemplates(): string[] {
  return proxyTemplatePaths.map((templatePath) => readRepoFile(templatePath));
}

void test('DNS fixture cleanup uses only recorded resources and releases its directory', async () => {
  const fixture = mkdtempSync(path.join(tmpdir(), 'rivet-dns-cleanup-test-'));
  const containers = new Set(['owned-container']);
  const calls: string[][] = [];
  try {
    await cleanupProxyDnsFixture({
      containers,
      networkId: 'owned-network-id',
      fixture,
      docker: (...args: string[]) => calls.push(args),
    });
    assert.deepEqual(calls, [
      ['rm', '-f', 'owned-container'],
      ['network', 'rm', 'owned-network-id'],
    ]);
    assert.equal(containers.size, 0);
    assert.equal(existsSync(fixture), false);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

void test('DNS fixture cleanup failures cannot pass or erase the original failure', async () => {
  for (const originalFailure of [undefined, new Error('original routing failure')]) {
    const fixture = mkdtempSync(path.join(tmpdir(), 'rivet-dns-cleanup-test-'));
    const containers = new Set(['first-owned-container', 'second-owned-container']);
    const calls: string[][] = [];
    const removalFailure = new Error('Docker removal failed');
    try {
      await assert.rejects(
        cleanupProxyDnsFixture({
          containers,
          networkId: 'owned-network-id',
          fixture,
          failure: originalFailure,
          docker: (...args: string[]) => {
            calls.push(args);
            if (args.at(-1) !== 'second-owned-container') throw removalFailure;
          },
        }),
        (error: unknown) => {
          assert.ok(error instanceof AggregateError);
          assert.equal(error.errors.length, originalFailure ? 3 : 2);
          if (originalFailure) assert.equal(error.errors[0], originalFailure);
          for (const cleanupError of error.errors.slice(originalFailure ? 1 : 0)) {
            assert.equal(cleanupError.cause, removalFailure);
          }
          return true;
        },
      );
      assert.deepEqual(calls, [
        ['rm', '-f', 'first-owned-container'],
        ['rm', '-f', 'second-owned-container'],
        ['network', 'rm', 'owned-network-id'],
      ]);
      assert.deepEqual([...containers], ['first-owned-container']);
      assert.equal(existsSync(fixture), false, 'a failed Docker cleanup must still release temporary files');
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  }
});

void test('DNS fixture finalization preserves a test failure when no Docker resource was created', async () => {
  const fixture = mkdtempSync(path.join(tmpdir(), 'rivet-dns-cleanup-test-'));
  const originalFailure = new Error('Docker startup unavailable');
  try {
    await assert.rejects(
      cleanupProxyDnsFixture({
        containers: new Set(),
        fixture,
        failure: originalFailure,
        docker: () => assert.fail('No uncreated network may be removed'),
      }),
      (error: unknown) => error === originalFailure,
    );
    assert.equal(existsSync(fixture), false);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

void test('a network removal failure alone fails otherwise successful DNS verification', async () => {
  const fixture = mkdtempSync(path.join(tmpdir(), 'rivet-dns-cleanup-test-'));
  const removalFailure = new Error('network is still in use');
  try {
    await assert.rejects(
      cleanupProxyDnsFixture({
        containers: new Set(),
        networkId: 'owned-network-id',
        fixture,
        docker: () => {
          throw removalFailure;
        },
      }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /owned-network-id/);
        assert.equal(error.cause, removalFailure);
        return true;
      },
    );
    assert.equal(existsSync(fixture), false);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

void test('proxy DNS refresh keeps shared upstream peers independently of request-time resolution', () => {
  // check-ci-workflows.mjs owns exact image-pin validation against the scanner's
  // security policy. This contract owns DNS behavior, not a second version check.
  for (const template of readProxyTemplates()) {
    assert.match(template, /resolver [^;]+ valid=30s ipv6=off;/);
    assert.match(template, /resolver_timeout 5s;/);
    for (const role of ['web', 'api', 'execution', 'executor']) {
      const group = extractBracedBlock(template, new RegExp(`upstream rivet_${role}\\s*\\{`));
      assert.match(group, new RegExp(`zone rivet_${role} 64k;`));
      assert.match(group, /server [^;]+ resolve;/);
      if (['api', 'execution'].includes(role)) assert.match(group, /keepalive 0;/);
      assert.match(template, new RegExp(`set \\$${role}_upstream http://rivet_${role}/?;`));
    }
    assert.match(template, /set \$api_ui_auth_check_upstream http:\/\/rivet_api\/ui-auth\/check;/);
    // DNS resilience must not permit replaying an accepted mutating request.
    assert.doesNotMatch(template, /proxy_next_upstream[^;]*non_idempotent/);
    assert.doesNotMatch(template, /proxy_cache_use_stale/);
  }
  for (const index of [0, 1]) {
    const template = readProxyTemplates()[index]!;
    assert.match(template, /proxy_redirect \$api_ui_auth_origin\/ \/__rivet_auth\/;/);
    assert.doesNotMatch(template, /proxy_redirect \$api_ui_auth_upstream/);
  }
});

function proxyLocation(template: string, locationPattern: RegExp): string {
  return extractBracedBlock(template, locationPattern);
}

function proxyPublicLocation(template: string, locationPattern: RegExp): string {
  const publicServer = extractBracedBlock(
    template,
    /server\s*\{(?=\s*listen (?:80|8080|\$\{RIVET_PROXY_INTERNAL_LISTEN\});)/,
  );
  return extractBracedBlock(publicServer, locationPattern);
}

function composeServiceBlock(compose: string, service: string): string {
  const marker = `\n  ${service}:`;
  const markerIndex = compose.indexOf(marker);
  assert.notEqual(markerIndex, -1, `Expected ${service} service to exist.`);
  const start = markerIndex + 1;
  const afterMarker = start + marker.length - 1;
  const nextService = /\r?\n  [a-z][a-z0-9_-]*:/i.exec(compose.slice(afterMarker));
  return compose.slice(start, nextService ? afterMarker + nextService.index : compose.length);
}

function composeServiceNames(compose: string): string[] {
  const services = compose.split(/^services:\r?$/m)[1]?.split(/^\S.*:\r?$/m)[0];
  assert.ok(services, 'Expected a Compose services section.');
  const names = [...services.matchAll(/^  ([a-z][a-z0-9_-]*):\r?$/gim)].map((match) => match[1]!);
  assert.ok(names.length > 0, 'Expected at least one Compose service.');
  return names;
}

void test('supported Compose proxies consume authenticated settings projections for SQLite and legacy installations', () => {
  for (const file of [
    'deploy/studio-server/compose/docker-compose.yml',
    'deploy/studio-server/compose/docker-compose.dev.yml',
  ]) {
    assert.match(
      composeServiceBlock(readRepoFile(file), 'proxy'),
      /RIVET_PROXY_SETTINGS_URL=http:\/\/api:80\/internal\/app-settings\/proxy-config/,
    );
  }
});

void test('single-VM TLS overlay preserves the existing proxy gate behind a loopback-only hop', () => {
  const image = readRepoFile('deploy/studio-server/images/proxy/Dockerfile');
  const overlay = readRepoFile('deploy/studio-server/compose/docker-compose.vm-tls.yml');
  const compose = readRepoFile('deploy/studio-server/compose/docker-compose.yml');
  const edge = readRepoFile('deploy/studio-server/images/proxy/vm-tls.conf.template');
  const hop = readRepoFile('deploy/studio-server/images/proxy/vm-edge-proxy.conf');
  const normalizer = readRepoFile('deploy/studio-server/images/proxy/normalize-workflow-paths.sh');
  assert.match(image, /ENV RIVET_PROXY_INTERNAL_LISTEN=8080/);
  assert.match(composeServiceBlock(compose, 'proxy'), /read_only: true/);
  assert.match(overlay, /cap_drop: \[ALL\]/);
  assert.match(composeServiceBlock(compose, 'proxy'), /tmpfs:[\s\S]*\/tmp:rw,nosuid,noexec,size=512m/);
  assert.match(overlay, /RIVET_PROXY_INTERNAL_LISTEN=127\.0\.0\.1:18081/);
  assert.match(overlay, /RIVET_PROXY_HTTPS_PORT=\$\{RIVET_HTTPS_PORT:-443\}/);
  assert.match(overlay, /RIVET_TRUSTED_FORWARDING_PROXIES=127\.0\.0\.1\/32/);
  assert.match(overlay, /\/run\/rivet\/tls\/cert\.pem:ro/);
  assert.match(overlay, /\/run\/rivet\/tls\/key\.pem:ro/);
  assert.match(
    edge,
    /listen 8080;\s*server_name \$\{RIVET_PROXY_PUBLIC_HOST\};\s*return 301 https:\/\/\$host\$\{RIVET_PROXY_HTTPS_REDIRECT_SUFFIX\}\$request_uri;/,
  );
  assert.match(edge, /listen 8080;\s*server_name \$\{RIVET_PROXY_INTERNAL_HOST\};/);
  assert.match(edge, /listen 8443 ssl;\s*http2 on;\s*server_name \$\{RIVET_PROXY_PUBLIC_HOST\};/);
  assert.match(hop, /proxy_pass http:\/\/127\.0\.0\.1:18081;/);
  assert.match(hop, /proxy_set_header X-Forwarded-For \$remote_addr;/);
  assert.match(hop, /proxy_set_header X-Rivet-Proxy-Auth "";/);
  assert.match(hop, /proxy_set_header X-Rivet-Executor-Auth "";/);
  assert.match(hop, /proxy_set_header X-Rivet-Ui-Return-To "";/);
  assert.match(normalizer, /incomplete VM TLS proxy configuration/);
});

void test('VM TLS fixture rejects a partial certificate pair before touching a supplied file', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'rivet-vm-tls-config-test-'));
  const cert = path.join(directory, 'existing.pem');
  try {
    writeFileSync(cert, 'keep this file');
    const before = statSync(cert);
    const result = spawnSync(
      process.execPath,
      [path.join(repoRoot, 'deploy/studio-server/scripts/verify-vm-nginx-tls.mjs')],
      {
        cwd: repoRoot,
        encoding: 'utf8',
        env: { ...process.env, PATH: '', RIVET_VM_TLS_FIXTURE_CERT: cert, RIVET_VM_TLS_FIXTURE_KEY: '' },
        timeout: 5_000,
      },
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /RIVET_VM_TLS_FIXTURE_CERT and RIVET_VM_TLS_FIXTURE_KEY must be supplied together/);
    const after = statSync(cert);
    assert.equal(after.size, before.size);
    assert.equal(after.mtimeMs, before.mtimeMs);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

void test('bodyless UI authentication does not apply its inherited body limit to restore uploads', () => {
  for (const template of readProxyTemplates()) {
    const auth = proxyLocation(template, /location = \/__rivet_ui_auth_check\s*\{/);
    assert.match(auth, /internal;/);
    assert.match(auth, /client_max_body_size 0;/);
    assert.match(auth, /proxy_pass_request_body off;/);
    assert.match(auth, /proxy_set_header Content-Length "";/);
  }
  const image = readRepoFile(proxyTemplatePaths[0]);
  const upload = proxyLocation(image, /location = \/api\/legacy-restore\/upload\s*\{/);
  assert.match(upload, /auth_request \/__rivet_ui_auth_check;/);
  assert.match(upload, /client_max_body_size 10g;/);
  assert.match(upload, /proxy_request_buffering off;/);
  const edge = readRepoFile('deploy/studio-server/images/proxy/vm-tls.conf.template');
  const uploads = [...edge.matchAll(/location = \/api\/legacy-restore\/upload\s*\{([^}]+)\}/g)];
  assert.equal(uploads.length, 2, 'private HTTP and public TLS must both permit restore uploads');
  for (const [, location] of uploads) {
    assert.match(location!, /client_max_body_size 10g;/);
    assert.match(location!, /include \/etc\/nginx\/vm-edge-proxy.conf;/);
  }
});

void test('VM TLS fixture does not change the supplied certificate pair', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'rivet-vm-tls-config-test-'));
  const cert = path.join(directory, 'existing-cert.pem');
  const key = path.join(directory, 'existing-key.pem');
  try {
    writeFileSync(cert, 'keep this certificate');
    writeFileSync(key, 'keep this key');
    if (process.platform !== 'win32') {
      chmodSync(cert, 0o600);
      chmodSync(key, 0o600);
    }
    const certBefore = statSync(cert);
    const keyBefore = statSync(key);
    const result = spawnSync(
      process.execPath,
      [path.join(repoRoot, 'deploy/studio-server/scripts/verify-vm-nginx-tls.mjs')],
      {
        cwd: repoRoot,
        encoding: 'utf8',
        env: { ...process.env, PATH: '', RIVET_VM_TLS_FIXTURE_CERT: cert, RIVET_VM_TLS_FIXTURE_KEY: key },
        timeout: 5_000,
      },
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /docker/);
    const certAfter = statSync(cert);
    const keyAfter = statSync(key);
    assert.equal(certAfter.size, certBefore.size);
    assert.equal(keyAfter.size, keyBefore.size);
    assert.equal(certAfter.mtimeMs, certBefore.mtimeMs);
    assert.equal(keyAfter.mtimeMs, keyBefore.mtimeMs);
    assert.equal(certAfter.mode, certBefore.mode);
    assert.equal(keyAfter.mode, keyBefore.mode);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

void test('proxy templates route public workflow traffic to the right API plane', () => {
  const imageProxyTemplate = readRepoFile('deploy/studio-server/images/proxy/default.conf.template');
  const proxyBootstrap = readRepoFile('deploy/studio-server/images/proxy/normalize-workflow-paths.sh');

  assert.match(
    proxyLocation(imageProxyTemplate, /location = \/__rivet_auth\s*\{/),
    /proxy_pass \$api_ui_auth_upstream;/,
  );
  assert.match(proxyLocation(imageProxyTemplate, /location \/api\/\s*\{/), /proxy_pass \$api_upstream;/);
  assert.match(imageProxyTemplate, /include \$\{RIVET_PUBLIC_ROUTES_INCLUDE_FILE\};/);
  assert.match(proxyBootstrap, /location \$\{RIVET_PUBLISHED_WORKFLOWS_BASE_PATH\}\/ \{/);
  assert.match(proxyBootstrap, /location \$\{RIVET_WEB_APPS_BASE_PATH\}\/ \{/);
  assert.match(proxyBootstrap, /location \$\{RIVET_LATEST_WORKFLOWS_BASE_PATH\}\/ \{/);
  assert.match(proxyBootstrap, /location \$\{RIVET_LATEST_WEB_APPS_BASE_PATH\}\/ \{/);
  assert.match(
    proxyBootstrap,
    /proxy_pass \\\$execution_upstream;[\s\S]*proxy_pass \\\$execution_upstream;[\s\S]*proxy_pass \\\$api_upstream;[\s\S]*proxy_pass \\\$api_upstream;/,
  );
  assert.match(proxyBootstrap, /location ~ \^\$\{RIVET_WEB_APPS_BASE_PATH\}\/\[\^\/\]\+\/actions\/ws\$ \{/);
  assert.match(proxyBootstrap, /location ~ \^\$\{RIVET_LATEST_WEB_APPS_BASE_PATH\}\/\[\^\/\]\+\/actions\/ws\$ \{/);
  assert.match(
    proxyBootstrap,
    /actions\/ws\$ \{[\s\S]*?proxy_pass \\\$execution_upstream;[\s\S]*?proxy_set_header Upgrade \\\$http_upgrade;[\s\S]*?proxy_read_timeout 86400s;[\s\S]*?proxy_buffering off;/,
  );
  assert.match(
    proxyBootstrap,
    /actions\/ws\$ \{[\s\S]*?proxy_pass \\\$api_upstream;[\s\S]*?proxy_set_header Upgrade \\\$http_upgrade;[\s\S]*?proxy_read_timeout 86400s;[\s\S]*?proxy_buffering off;/,
  );

  const latestDebuggerLocation = proxyLocation(imageProxyTemplate, /location \/ws\/latest-debugger\s*\{/);
  assert.match(latestDebuggerLocation, /proxy_pass \$api_upstream\$request_uri;/);
  for (const template of readProxyTemplates()) {
    assert.doesNotMatch(template, /\$api_latest_debugger_upstream\b/, 'obsolete fixed-path upstream is removed');
    const location = proxyLocation(template, /location \/ws\/latest-debugger\s*\{/);
    assert.match(
      location,
      /proxy_pass \$api_upstream\$request_uri;/,
      'channel suffix and query must reach the API unchanged',
    );
    assert.match(location, /auth_request \/__rivet_ui_auth_check;/);
  }
  assert.match(latestDebuggerLocation, /proxy_set_header X-Rivet-Proxy-Auth \$\{RIVET_PROXY_AUTH_TOKEN\};/);
  assert.match(latestDebuggerLocation, /proxy_set_header Upgrade \$http_upgrade;/);
  assert.match(latestDebuggerLocation, /proxy_set_header Connection \$connection_upgrade;/);

  for (const proxyTemplate of readProxyTemplates()) {
    assert.doesNotMatch(proxyTemplate, /location\s+[^\{]*\/internal\/workflows(?:-latest)?\b/);
    assert.match(proxyPublicLocation(proxyTemplate, /location = \/internal\s*\{/), /return 404;/);
    assert.match(proxyPublicLocation(proxyTemplate, /location \^~ \/internal\/\s*\{/), /return 404;/);
  }
  assert.match(proxyBootstrap, /resolve_proxy_resolver\(\)/);
  assert.match(proxyBootstrap, /fetch_proxy_settings\(\)/);
  assert.match(proxyBootstrap, /X-Rivet-Proxy-Auth: \$\{RIVET_PROXY_AUTH_TOKEN\}/);
  assert.match(proxyBootstrap, /RIVET_PROXY_SETTINGS_URL/);
  assert.match(proxyBootstrap, /proxy settings refresh failed; keeping the last valid nginx configuration/);
  assert.doesNotMatch(
    proxyBootstrap,
    /export RIVET_PROXY_SETTINGS_FILE="\$\{RIVET_PROXY_SETTINGS_FILE:-\/tmp\/nginx\/rivet-proxy-settings\.json\}"/,
  );
  assert.match(
    proxyBootstrap,
    /public_route_settings_file="\$\{RIVET_PROXY_SETTINGS_FILE:-\$\{RIVET_APP_DATA_ROOT:-\/data\/rivet-app\}\/settings\/public-routes\.json\}"/,
  );

  assert.match(
    proxyBootstrap,
    /legacy_web_app_route_settings_file="\$\{RIVET_APP_DATA_ROOT:-\/data\/rivet-app\}\/settings\/web-app-routes\.json"/,
  );
  assert.match(proxyBootstrap, /normalize_public_route_setting\(\) \{/);
  assert.match(proxyBootstrap, /read_json_string_property "\$settings_file" "publishedWorkflowsBasePath"/);
  assert.match(proxyBootstrap, /read_json_string_property "\$settings_file" "latestWorkflowsBasePath"/);
  assert.match(proxyBootstrap, /read_json_string_property "\$settings_file" "publishedAppsBasePath"/);
  assert.match(proxyBootstrap, /read_json_string_property "\$settings_file" "latestAppsBasePath"/);
  assert.match(proxyBootstrap, /__rivet_auth\|api\|assets\|internal\|node_modules\|ui-auth\|ws/);
  assert.match(proxyBootstrap, /invalid public route settings file/);
  assert.match(proxyBootstrap, /RIVET_PUBLIC_ROUTES_SETTINGS_VALID=0/);
  assert.match(proxyBootstrap, /if \[ "\$\{RIVET_PUBLIC_ROUTES_SETTINGS_VALID:-1\}" != "1" \]; then[\s\S]*continue/);
  assert.match(proxyBootstrap, /RIVET_PUBLISHED_APPS_BASE_PATH:-\$\{RIVET_WEB_APPS_BASE_PATH:-\}/);
  assert.match(proxyBootstrap, /RIVET_LATEST_APPS_BASE_PATH:-\$\{RIVET_LATEST_WEB_APPS_BASE_PATH:-\}/);
  assert.match(proxyBootstrap, /write_public_routes_include\(\)/);
  assert.match(proxyBootstrap, /mkdir -p "\$output_dir"/);
  assert.match(proxyBootstrap, /RIVET_PUBLIC_ROUTES_INCLUDE_FILE:-\/tmp\/nginx\/rivet-public-routes\.inc/);
  assert.doesNotMatch(
    proxyBootstrap,
    /RIVET_PUBLIC_ROUTES_INCLUDE_FILE:-\$NGINX_ENVSUBST_OUTPUT_DIR\/rivet-public-routes\.conf/,
  );
  assert.match(proxyBootstrap, /nginx -t/);
  assert.match(proxyBootstrap, /nginx -s reload/);
  assert.match(
    proxyBootstrap,
    /export RIVET_PROXY_RESOLVER="\$\(resolve_proxy_resolver "\$\{RIVET_PROXY_RESOLVER:-\}"\)"/,
  );
});

void test('proxy templates replace client correlation IDs before forwarding requests', () => {
  for (const template of readProxyTemplates()) {
    assert.match(template, /proxy_set_header X-Rivet-Correlation-Id \$request_id;/);
  }
});

void test('proxy templates keep the authenticated workflow-tree event stream unbuffered and long-lived', () => {
  for (const template of readProxyTemplates()) {
    const streamLocation = proxyLocation(template, /location = \/api\/workflows\/tree\/events\s*\{/);
    const apiLocationIndex = template.indexOf('location /api/ {');
    const streamLocationIndex = template.indexOf('location = /api/workflows/tree/events {');

    assert.notEqual(streamLocationIndex, -1);
    assert.ok(streamLocationIndex < apiLocationIndex, 'The exact SSE route must precede the generic API route.');
    assert.match(streamLocation, /auth_request \/__rivet_ui_auth_check;/);
    assert.match(streamLocation, /proxy_http_version 1\.1;/);
    assert.match(streamLocation, /proxy_set_header X-Rivet-Proxy-Auth \$\{RIVET_PROXY_AUTH_TOKEN\};/);
    assert.match(streamLocation, /proxy_buffering off;/);
    assert.match(streamLocation, /proxy_cache off;/);
    assert.match(streamLocation, /proxy_read_timeout 86400s;/);
    assert.match(streamLocation, /proxy_send_timeout 86400s;/);
  }
});

void test('proxy UI gate prompt is API-rendered and receives the original route', () => {
  const proxyBootstrap = readRepoFile('deploy/studio-server/images/proxy/normalize-workflow-paths.sh');
  const proxyDockerfile = readRepoFile('deploy/studio-server/images/proxy/Dockerfile');
  const prodCompose = readRepoFile('deploy/studio-server/compose/docker-compose.yml');
  const devCompose = readRepoFile('deploy/studio-server/compose/docker-compose.dev.yml');

  for (const template of readProxyTemplates()) {
    const rootLocation = proxyPublicLocation(template, /location \/\s*\{/);
    const apiLocation = proxyLocation(template, /location \/api\/\s*\{/);
    const authCheckLocation = proxyLocation(template, /location = \/__rivet_ui_auth_check\s*\{/);
    const promptLocation = proxyLocation(template, /location @web_with_ui_gate_prompt\s*\{/);
    assert.match(template, /set \$api_ui_auth_check_upstream .*\/ui-auth\/check;/);
    assert.match(template, /set \$api_ui_auth_prompt_upstream .*\/ui-auth\/prompt;/);
    assert.match(template, /ui-auth\/check/);
    assert.match(template, /ui-auth\/prompt/);
    assert.match(rootLocation, /auth_request \/__rivet_ui_auth_check;/);
    assert.match(apiLocation, /auth_request \/__rivet_ui_auth_check;/);
    assert.match(authCheckLocation, /proxy_pass \$api_ui_auth_check_upstream;/);
    assert.match(authCheckLocation, /proxy_pass_request_body off;/);
    assert.match(authCheckLocation, /proxy_set_header X-Rivet-Token-Free-Host "";/);
    assert.match(promptLocation, /proxy_pass \$api_ui_auth_prompt_upstream;/);
    assert.match(promptLocation, /proxy_set_header X-Rivet-Ui-Return-To \$request_uri;/);
    assert.doesNotMatch(promptLocation, /try_files \/ui-gate-prompt\.html =500;/);
  }

  assert.doesNotMatch(proxyBootstrap, /stage_ui_gate_prompt\(\)/);
  assert.doesNotMatch(proxyBootstrap, /ui-gate-prompt\.html/);
  assert.doesNotMatch(proxyDockerfile, /ui-gate-prompt\.html/);
  assert.doesNotMatch(devCompose, /ui-gate-prompt\.html:/);
  assert.doesNotMatch(prodCompose, /image\/proxy\/ui-gate-prompt\.html:/);
});

void test('proxy templates forward hosted web apps to the API-owned auth layer', () => {
  const proxyBootstrap = readRepoFile('deploy/studio-server/images/proxy/normalize-workflow-paths.sh');
  const prodCompose = readRepoFile('deploy/studio-server/compose/docker-compose.yml');
  const devCompose = readRepoFile('deploy/studio-server/compose/docker-compose.dev.yml');
  const managedCompose = readRepoFile('deploy/studio-server/compose/docker-compose.managed-services.yml');
  assert.doesNotMatch(proxyBootstrap, /normalize_web_apps_auth_mode\(\)/);
  assert.match(
    proxyBootstrap,
    /RIVET_TRUST_INCOMING_FORWARDED_HEADERS="\$\(normalize_bool "\$\{RIVET_TRUST_INCOMING_FORWARDED_HEADERS:-\}" "0"\)"/,
  );
  assert.doesNotMatch(proxyBootstrap, /RIVET_WEB_APPS_AUTH_MODE/);
  assert.match(
    prodCompose,
    /RIVET_TRUST_INCOMING_FORWARDED_HEADERS=\$\{RIVET_TRUST_INCOMING_FORWARDED_HEADERS:-false\}/,
  );
  assert.match(
    devCompose,
    /RIVET_TRUST_INCOMING_FORWARDED_HEADERS=\$\{RIVET_TRUST_INCOMING_FORWARDED_HEADERS:-false\}/,
  );
  assert.doesNotMatch(prodCompose, /RIVET_UI_TOKEN_FREE_HOSTS/);
  assert.doesNotMatch(devCompose, /RIVET_UI_TOKEN_FREE_HOSTS/);
  assert.match(prodCompose, /RIVET_CORS_ALLOWED_ORIGINS=\$\{RIVET_CORS_ALLOWED_ORIGINS:-\}/);
  assert.match(devCompose, /RIVET_CORS_ALLOWED_ORIGINS=\$\{RIVET_CORS_ALLOWED_ORIGINS:-\}/);
  for (const compose of [prodCompose, devCompose]) {
    assert.match(
      compose,
      /proxy:[\s\S]*?- type: volume\s+source: rivet_data\s+target: \/data\/rivet-app\s+read_only: true\s+volume:\s+nocopy: true/,
    );
  }
  assert.match(devCompose, /['"]\$\{RIVET_LOCAL_BIND_HOST:-127\.0\.0\.1\}:\$\{RIVET_API_PORT:-3100\}:80['"]/);
  assert.match(
    managedCompose,
    /"\$\{RIVET_LOCAL_BIND_HOST:-127\.0\.0\.1\}:\$\{RIVET_WORKFLOWS_LOCAL_DOCKER_POSTGRES_PORT:-54329\}:5432"/,
  );
  assert.match(
    managedCompose,
    /"\$\{RIVET_LOCAL_BIND_HOST:-127\.0\.0\.1\}:\$\{RIVET_WORKFLOWS_LOCAL_DOCKER_OBJECT_STORAGE_PORT:-9000\}:9000"/,
  );
  assert.match(
    managedCompose,
    /"\$\{RIVET_LOCAL_BIND_HOST:-127\.0\.0\.1\}:\$\{RIVET_WORKFLOWS_LOCAL_DOCKER_OBJECT_STORAGE_CONSOLE_PORT:-9001\}:9001"/,
  );
  const retiredAuthEnvPattern =
    /RIVET_WEB_APPS_AUTH_MODE|RIVET_SERVER_UI_OAUTH_|(^|\W)OAUTH_PROVIDER|(^|\W)OAUTH_CLIENT_SECRET|(^|\W)OAUTH_DEBUG_LOG_PROFILE/;
  assert.doesNotMatch(prodCompose, retiredAuthEnvPattern);
  assert.doesNotMatch(devCompose, retiredAuthEnvPattern);

  for (const template of readProxyTemplates()) {
    assert.match(
      template,
      /map "\$\{RIVET_TRUST_INCOMING_FORWARDED_HEADERS\}:\$http_x_forwarded_host" \$rivet_forwarded_host/,
    );
    assert.match(template, /default \$http_host;/);
    assert.match(template, /\~\^1:\(\.\+\)\$ \$1;/);
    assert.doesNotMatch(template, /map \$rivet_forwarded_host \$rivet_forwarded_hostname/);
    assert.match(
      template,
      /map "\$\{RIVET_TRUST_INCOMING_FORWARDED_HEADERS\}:\$http_x_forwarded_proto" \$rivet_forwarded_proto/,
    );
    assert.match(template, /default \$scheme;/);
    assert.match(template, /RIVET_CLIENT_ADDRESS_INCLUDE_FILE/);
    assert.match(template, /include \$\{RIVET_CLIENT_ADDRESS_INCLUDE_FILE\};/);
    assert.doesNotMatch(template, /RIVET_UI_TOKEN_FREE_HOSTS_REGEX/);
    assert.doesNotMatch(template, /rivet_ui_cookie_secure_suffix|rivet_ui_gate_result|RIVET_UI_SESSION_TOKEN/);
    assert.doesNotMatch(template, /RIVET_WEB_APPS_AUTH_MODE|rivet_web_apps_gate_result|rivet_web_apps_use_ui_gate/);
    assert.doesNotMatch(template, /proxy_set_header X-Forwarded-Proto \$scheme;/);
    assert.match(template, /include \$\{RIVET_PUBLIC_ROUTES_INCLUDE_FILE\};/);
  }

  assert.match(proxyBootstrap, /proxy_set_header X-Rivet-Token-Free-Host "";/);
  assert.match(proxyBootstrap, /proxy_set_header X-Forwarded-Host \\\$rivet_forwarded_host;/);
  assert.match(proxyBootstrap, /proxy_set_header X-Forwarded-Proto \\\$rivet_forwarded_proto;/);
});

void test('dev backend exposes the host machine to both Node execution processes', () => {
  const devCompose = readRepoFile('deploy/studio-server/compose/docker-compose.dev.yml');

  assert.equal((devCompose.match(/host\.docker\.internal:host-gateway/g) ?? []).length, 1);
  assert.equal(
    (devCompose.match(/RIVET_NODE_EXECUTOR_PROXY_BYPASS_HOSTS=\$\{RIVET_NODE_EXECUTOR_PROXY_BYPASS_HOSTS:-\}/g) ?? [])
      .length,
    1,
  );
});

void test('frontend mode changes refresh Nginx resolution without restarting executor sockets', () => {
  const proxy = composeServiceBlock(readRepoFile('deploy/studio-server/compose/docker-compose.dev.yml'), 'proxy');
  const frontendDependency = proxy.split('\n      web:')[1]!.split('\n      api:')[0]!;
  assert.doesNotMatch(frontendDependency, /restart: true/);
  assert.match(proxy, /api:\s*\r?\n\s*condition: service_healthy\s*\r?\n\s*restart: true/);
  assert.match(readRepoFile('deploy/studio-server/scripts/dev-docker.mjs'), /exec -T proxy nginx -s reload/);
});

void test('compose fallback artifact mounts stay isolated under app data', () => {
  const prodCompose = readRepoFile('deploy/studio-server/compose/docker-compose.yml');
  const devCompose = readRepoFile('deploy/studio-server/compose/docker-compose.dev.yml');

  for (const compose of [prodCompose, devCompose]) {
    assert.match(compose, /\$\{RIVET_WORKFLOWS_HOST_PATH:-\.\.\/\.\.\/\.\.\/\.data\/workflows\}:\/workflows/);
    assert.match(
      compose,
      /\$\{RIVET_WORKFLOW_RECORDINGS_HOST_PATH:-\.\.\/\.\.\/\.\.\/\.data\/workflow-recordings\}:\/workflow-recordings/,
    );
    assert.match(
      compose,
      /\$\{RIVET_RUNTIME_LIBS_HOST_PATH:-\.\.\/\.\.\/\.\.\/\.data\/runtime-libraries\}:\/data\/runtime-libraries/,
    );
    assert.doesNotMatch(compose, /\$\{RIVET_WORKFLOWS_HOST_PATH:-\.\.\/\.\.\/\.\.\/workflows\}:\/workflows/);
    assert.doesNotMatch(
      compose,
      /\$\{RIVET_WORKFLOW_RECORDINGS_HOST_PATH:-\.\.\/\.\.\/\.\.\/workflow-recordings\}:\/workflow-recordings/,
    );
  }
});

void test('proxy templates keep HTTP workflow routes bounded and websocket routes long-lived', () => {
  const proxyDockerfile = readRepoFile('deploy/studio-server/images/proxy/Dockerfile');
  const prodCompose = readRepoFile('deploy/studio-server/compose/docker-compose.yml');
  const devCompose = readRepoFile('deploy/studio-server/compose/docker-compose.dev.yml');

  for (const template of readProxyTemplates()) {
    for (const locationPattern of [/location \/api\/\s*\{/]) {
      const location = proxyLocation(template, locationPattern);
      assert.match(location, /include \$\{RIVET_PROXY_TIMEOUT_INCLUDE_FILE\};/);
    }

    assert.match(proxyLocation(template, /location \/ws\/latest-debugger\s*\{/), /proxy_read_timeout 86400s;/);
    assert.match(proxyLocation(template, /location \/ws\/executor\/internal\s*\{/), /proxy_read_timeout 86400s;/);
  }

  const proxyBootstrap = readRepoFile('deploy/studio-server/images/proxy/normalize-workflow-paths.sh');
  assert.match(
    proxyBootstrap,
    /runtime_limit_settings_file="\$\{RIVET_PROXY_SETTINGS_FILE:-\$\{RIVET_APP_DATA_ROOT:-\/data\/rivet-app\}\/settings\/runtime-limits\.json\}"/,
  );
  assert.match(proxyBootstrap, /read_json_scalar_property "\$runtime_limit_settings_file" "proxyReadTimeoutSeconds"/);
  assert.match(
    proxyBootstrap,
    /read_json_scalar_property "\$runtime_limit_settings_file" "webAppActionRequestLimitBytes"/,
  );
  assert.match(proxyBootstrap, /\*\[!0123456789\]\*/);
  assert.match(proxyBootstrap, /RIVET_PROXY_READ_TIMEOUT="\$\{proxy_read_timeout_seconds\}s"/);
  assert.match(proxyBootstrap, /RIVET_WEB_APP_ACTION_REQUEST_LIMIT_BYTES="\$web_app_action_request_limit_bytes"/);
  assert.match(proxyBootstrap, /read_runtime_limit_settings/);
  assert.match(proxyBootstrap, /RIVET_PROXY_TIMEOUT_INCLUDE_FILE:-\/tmp\/nginx\/rivet-proxy-timeout\.inc/);
  assert.match(proxyBootstrap, /write_proxy_timeout_include\(\)/);
  assert.match(proxyBootstrap, /write_proxy_timeout_include "\$RIVET_PROXY_TIMEOUT_INCLUDE_FILE"/);
  assert.match(proxyBootstrap, /proxy_read_timeout \$\{RIVET_PROXY_READ_TIMEOUT\};/);
  assert.match(proxyBootstrap, /proxy_send_timeout \$\{RIVET_PROXY_READ_TIMEOUT\};/);
  assert.match(proxyBootstrap, /include \$\{RIVET_PROXY_TIMEOUT_INCLUDE_FILE\};/);
  assert.match(proxyBootstrap, /client_max_body_size \$\{RIVET_WEB_APP_ACTION_REQUEST_LIMIT_BYTES\};/);
  assert.match(proxyBootstrap, /previous_proxy_timeout_include/);
  assert.match(proxyDockerfile, /ENV RIVET_PROXY_READ_TIMEOUT=180s/);
  assert.doesNotMatch(prodCompose, /RIVET_PROXY_READ_TIMEOUT/);
  assert.doesNotMatch(devCompose, /RIVET_PROXY_READ_TIMEOUT/);
});

void test('executor image and Compose contracts keep the websocket port independent from API PORT', () => {
  const executorEntrypoint = readRepoFile('deploy/studio-server/images/executor/entrypoint.sh');
  const executorDockerfile = readRepoFile('deploy/studio-server/images/executor/Dockerfile');
  const executorBundler = readRepoFile('packages/studio-server-executor/build/bundle-executor.cjs');
  const executorHost = readRepoFile('packages/studio-server-executor/src/executor.mts');
  const composeExecutorDockerfile = readRepoFile('deploy/studio-server/compose/docker/Dockerfile.executor');
  const prodCompose = readRepoFile('deploy/studio-server/compose/docker-compose.yml');
  const devCompose = readRepoFile('deploy/studio-server/compose/docker-compose.dev.yml');

  assert.match(executorEntrypoint, /RIVET_EXECUTOR_PORT="\$\{RIVET_EXECUTOR_PORT:-21889\}"/);
  assert.match(
    executorEntrypoint,
    /executor-bundle\.cjs --host "\$\{RIVET_EXECUTOR_HOST\}" --port "\$\{RIVET_EXECUTOR_PORT\}"/,
  );
  assert.doesNotMatch(executorEntrypoint, /executor-bundle\.cjs --port "\$\{PORT\}"/);

  for (const dockerfile of [executorDockerfile, composeExecutorDockerfile]) {
    assert.match(dockerfile, /yarn workspace @valerypopoff\/rivet-studio-server-executor run build/);
    assert.match(dockerfile, /packages\/studio-server-executor\/dist\/executor-bundle\.cjs/);
    assert.match(dockerfile, /ENV RIVET_EXECUTOR_PORT=21889/);
    assert.match(dockerfile, /ENV RIVET_EXECUTOR_HOST=0\.0\.0\.0/);
    assert.doesNotMatch(dockerfile, /wrapper\/|\.rivet-package-links|--from=rivet_/);
  }

  assert.match(executorBundler, /studioServerExecutorDir[\s\S]*packages', 'studio-server-executor'/);
  assert.match(executorBundler, /'import\.meta\.url': '__filename'/);
  assert.match(executorHost, /startAppExecutor/);
  assert.match(executorHost, /createHttpRivetLLMProfileHealthStore/);

  const developmentApi = composeServiceBlock(devCompose, 'api');
  assert.doesNotMatch(devCompose, /^  executor:/m);
  assert.match(developmentApi, /RIVET_BACKEND_EXECUTOR_PORT=21889/);
  assert.match(developmentApi, /dev-backend-supervisor\.mjs/);
  assert.match(developmentApi, /target: \/data\/rivet-app/);
  assert.match(developmentApi, /target: \/home\/rivet\/\.local\/share\/com\.valerypopoff\.rivet2/);
  assert.match(
    readRepoFile('deploy/studio-server/compose/nginx/default.dev.conf.template'),
    /set \$executor_internal_upstream http:\/\/rivet_executor\/internal;/,
  );
  const productionApi = composeServiceBlock(prodCompose, 'api');
  assert.doesNotMatch(prodCompose, /^  executor:/m);
  assert.match(productionApi, /entrypoint: \[['"]node['"], ['"]\/opt\/rivet\/backend-supervisor\.mjs['"]\]/);
  assert.match(productionApi, /RIVET_BACKEND_EXECUTOR_PORT=21889/);
  assert.match(productionApi, /target: \/home\/rivet\/\.local\/share\/com\.valerypopoff\.rivet2/);
  assert.match(composeServiceBlock(prodCompose, 'proxy'), /RIVET_EXECUTOR_UPSTREAM_HOST=api/);
});

void test('Docker launchers attach the selected dotenv only to the combined backend', () => {
  const runtimeEnvCompose = readRepoFile('deploy/studio-server/compose/docker-compose.runtime-env.yml');
  const devLauncher = readRepoFile('deploy/studio-server/scripts/dev-docker.mjs');
  const prodLauncher = readRepoFile('deploy/studio-server/scripts/prod-docker.mjs');

  assert.match(
    runtimeEnvCompose,
    /services:\s*\n\s*api:\s*\n\s*env_file:\s*\n\s*- ['"]\$\{RIVET_RUNTIME_ENV_FILE\}['"]/,
  );
  assert.doesNotMatch(runtimeEnvCompose, /\n\s*(?:executor|web|proxy):\s*\n/);
  for (const launcher of [devLauncher, prodLauncher]) {
    assert.match(launcher, /mergedEnv\.RIVET_RUNTIME_ENV_FILE = envPath/);
  }
  assert.match(devLauncher, /deploy\/studio-server\/compose\/docker-compose\.runtime-env\.yml/);
  assert.match(prodLauncher, /deploy\/studio-server\/compose\/docker-compose\.runtime-env\.yml/);
  for (const launcher of [devLauncher, prodLauncher]) {
    assert.match(launcher, /config --no-interpolate --no-env-resolution --no-path-resolution/);
  }
});

void test('images and local launchers build directly from the monorepo workspace', () => {
  const apiDockerfile = readRepoFile('deploy/studio-server/images/api/Dockerfile');
  const webDockerfile = readRepoFile('deploy/studio-server/images/web/Dockerfile');
  const composeWebDockerfile = readRepoFile('deploy/studio-server/compose/docker/Dockerfile.web');
  const executorDockerfile = readRepoFile('deploy/studio-server/images/executor/Dockerfile');
  const apiEntrypoint = readRepoFile('deploy/studio-server/images/api/entrypoint.sh');
  const prodCompose = readRepoFile('deploy/studio-server/compose/docker-compose.yml');
  const devCompose = readRepoFile('deploy/studio-server/compose/docker-compose.dev.yml');
  const managedServicesCompose = readRepoFile('deploy/studio-server/compose/docker-compose.managed-services.yml');
  const devDockerLauncher = readRepoFile('deploy/studio-server/scripts/dev-docker.mjs');
  const dockerLauncher = readRepoFile('deploy/studio-server/scripts/lib/docker-launcher.mjs');
  const prodDockerLauncher = readRepoFile('deploy/studio-server/scripts/prod-docker.mjs');

  for (const dockerfile of [apiDockerfile, webDockerfile, executorDockerfile]) {
    // Source-copy layout is owned by verify-repo-structure.mjs. Production
    // images copy dependency metadata before sources to preserve install layers;
    // requiring COPY . . here would contradict that cache-safety contract.
    assert.match(dockerfile, /yarn install --immutable/);
    assert.doesNotMatch(
      dockerfile,
      /wrapper\/|rivet_source|rivet_dependency_metadata|\.rivet-package-links|--preserve-symlinks/,
    );
  }
  assert.match(apiDockerfile, /yarn build:runtime/);
  assert.match(
    apiDockerfile,
    /yarn workspace @valerypopoff\/rivet-studio-server-api exec tsc -p tsconfig\.runtime\.json/,
  );
  assert.match(webDockerfile, /yarn build:hosted-web-deps/);
  assert.match(webDockerfile, /studio-server-web\/production\/server\.mjs --bundle/);
  assert.match(webDockerfile, /--outfile=\/app\/web-server\.mjs/);
  assert.match(webDockerfile, /COPY --from=builder --chown=10001:10001 \/app\/web-server\.mjs \/app\/web-server\.mjs/);
  assert.match(webDockerfile, /CMD \["node", "\/app\/web-server\.mjs"\]/);
  assert.doesNotMatch(webDockerfile, /npm install -g serve@|\/usr\/local\/lib\/node_modules\/serve/);
  assert.match(composeWebDockerfile, /npm install -g serve@14\.2\.6/);
  assert.match(executorDockerfile, /yarn build:runtime/);
  assert.doesNotMatch(executorDockerfile, /build:executor-runtime|rivet-app-executor run build/);
  assert.match(apiEntrypoint, /exec node \/app\/packages\/studio-server-api\/dist\/studio-server-api\/src\/serve\.js/);
  assert.match(apiEntrypoint, /assertServerDeploymentContract\(\)/);

  for (const compose of [prodCompose, devCompose]) {
    assert.match(compose, /context: \.\.\/\.\.\/\.\./);
    assert.doesNotMatch(compose, /additional_contexts|rivet_source|rivet_dependency_metadata|\/workspace\/rivet/);
    assert.match(compose, /api:[\s\S]*healthcheck:[\s\S]*\/readyz/);
    assert.match(compose, /api:[\s\S]*stop_grace_period: 150s/);
  }
  assert.match(prodCompose, /dockerfile: deploy\/studio-server\/images\/api\/Dockerfile/);
  for (const [service, paths] of [
    ['proxy', ['/tmp']],
    ['web', ['/tmp', '/var/tmp']],
    ['filesystem-artifacts-init', ['/tmp', '/var/tmp']],
    ['api', ['/tmp', '/var/tmp']],
  ] as const) {
    const block = composeServiceBlock(prodCompose, service);
    for (const scratchPath of paths) {
      assert.match(block, new RegExp(`${scratchPath}:rw,nosuid,[^\\n]*size=[^\\n]+`));
    }
  }
  for (const service of ['proxy', 'web', 'filesystem-artifacts-init']) {
    assert.match(composeServiceBlock(prodCompose, service), /read_only: true/);
  }
  assert.match(composeServiceBlock(prodCompose, 'api'), /- TMPDIR=\/tmp/);
  assert.match(composeServiceBlock(prodCompose, 'api'), /- npm_config_cache=\/tmp\/npm-cache/);
  assert.match(apiDockerfile, /ENV TMPDIR=\/tmp/);
  assert.match(apiDockerfile, /ENV npm_config_cache=\/tmp\/npm-cache/);
  assert.match(devCompose, /dockerfile: deploy\/studio-server\/compose\/docker\/Dockerfile\.api/);
  assert.match(devCompose, /com\.valerypopoff\.rivet2\.dev-stack-input-fingerprint/);
  for (const service of composeServiceNames(devCompose)) {
    assert.match(composeServiceBlock(devCompose, service), /labels: \*dev-stack-labels/);
  }
  assert.match(managedServicesCompose, /com\.valerypopoff\.rivet2\.dev-stack-input-fingerprint/);
  const managedServiceNames = composeServiceNames(managedServicesCompose);
  for (const service of ['workflow-postgres', 'workflow-minio']) {
    assert.ok(managedServiceNames.includes(service), `Expected ${service} service to exist.`);
  }
  for (const service of managedServiceNames) {
    assert.match(composeServiceBlock(managedServicesCompose, service), /labels: \*dev-stack-labels/);
  }
  assert.match(devCompose, /\r?\n  api:\r?\n    labels: \*dev-stack-labels\r?\n(?:    #.*\r?\n)*    entrypoint: \[\]/);
  assert.match(devCompose, /node_modules\/\.studio-server-yarn-install-ok/);
  assert.match(
    devCompose,
    /\.\/nginx\/default\.dev\.conf\.template:\/etc\/nginx\/templates\/default\.conf\.template:ro/,
  );
  assert.doesNotMatch(devCompose, /\.\.\/nginx\/default\.dev\.conf\.template/);
  for (const service of ['web', 'api']) {
    const serviceBlock = composeServiceBlock(devCompose, service);
    assert.match(serviceBlock, /- YARN_CACHE_FOLDER=\/home\/rivet\/\.cache\/yarn/);
    assert.match(serviceBlock, /- YARN_NODE_LINKER=node-modules/);
    assert.match(serviceBlock, /- YARN_CHECKSUM_BEHAVIOR=ignore/);
    assert.match(serviceBlock, /- YARN_INSTALL_STATE_PATH=\/workspace\/node_modules\/\.yarn-install-state\.gz/);
    assert.match(serviceBlock, /- yarn_cache:\/home\/rivet\/\.cache\/yarn/);
  }
  const webService = composeServiceBlock(devCompose, 'web');
  assert.match(webService, /- HOSTED_VITE_CACHE_DIR=\/home\/rivet\/\.cache\/vite/);
  assert.match(webService, /- vite_cache:\/home\/rivet\/\.cache\/vite/);
  assert.match(devDockerLauncher, /node_modules\/\.studio-server-yarn-install-ok/);
  assert.match(devDockerLauncher, /const composeProject = 'rivet-studio-server-dev'/);
  assert.match(devDockerLauncher, /docker compose -p \$\{composeProject\}/);
  assert.match(devDockerLauncher, /composeProjectInputFingerprint/);
  assert.match(devDockerLauncher, /RIVET_DEV_STACK_INPUT_FINGERPRINT/);
  assert.match(devDockerLauncher, /reconcileComposeProjectConfiguration/);
  assert.match(devDockerLauncher, /down --remove-orphans --timeout 20/);
  assert.match(dockerLauncher, /Removing only project containers/);
  assert.match(dockerLauncher, /await run\(`docker rm --force \$\{containerIds\.join\(' '\)\}/);
  assert.doesNotMatch(dockerLauncher, /composeBase\} down --remove-orphans/);
  assert.match(devDockerLauncher, /Restarting the dev stack because dependency markers changed/);
  assert.match(dockerLauncher, /docker ps -aq --no-trunc/);
  // Command order, wait/build flags and dotenv selection are exercised through
  // the real entry points in launcher-startup.test.mjs, not their source layout.
  assert.match(devDockerLauncher, /readDockerWaitTimeoutSeconds/);
  assert.match(
    prodDockerLauncher,
    /DEFAULT_PRODUCTION_COMPOSE_PROJECT = 'compose'/,
    'the production launcher must retain the historical default while detecting the other standalone volume identity',
  );
  assert.match(prodDockerLauncher, /RIVET_STUDIO_SERVER_COMPOSE_PROJECT/);
  assert.match(
    prodDockerLauncher,
    /LEGACY_PRODUCTION_COMPOSE_PROJECTS = \['ops', DEFAULT_PRODUCTION_COMPOSE_PROJECT\]/,
  );
  assert.match(prodDockerLauncher, /return `docker compose -p \$\{project\} \$\{suffix\}`/);
  assert.match(prodDockerLauncher, /readDockerWaitTimeoutSeconds/);
  assert.doesNotMatch(
    `${devDockerLauncher}\n${prodDockerLauncher}`,
    /prepareRivetDockerContext|RIVET_SOURCE_|RIVET_DEPENDENCY_/,
  );
});

void test('CI and production launchers publish and run the Studio Server image set from one commit', () => {
  const imageBuildWorkflow = readRepoFile('.github/workflows/studio-server-images.yml').replace(/\r\n/g, '\n');
  const haScenarioWorkflow = readRepoFile('.github/workflows/studio-server-ha-scenario.yml').replace(/\r\n/g, '\n');
  const verificationWorkflow = readRepoFile('.github/workflows/studio-server-verify.yml').replace(/\r\n/g, '\n');
  const verificationJobs = readRepoFile('.github/workflows/studio-server-verification-jobs.yml').replace(/\r\n/g, '\n');
  const prodCompose = readRepoFile('deploy/studio-server/compose/docker-compose.yml');
  const prodDockerLauncher = readRepoFile('deploy/studio-server/scripts/prod-docker.mjs');
  const packageJson = readRepoJson<{
    packageManager: string;
    scripts: Record<string, string>;
  }>('package.json');
  const promotionIndex = /\r?\n  promote-images:\r?\n/.exec(imageBuildWorkflow)?.index ?? -1;

  assert.ok(promotionIndex > 0, 'expected a final image promotion job');
  assert.match(imageBuildWorkflow, /permissions:\s*\n\s+actions: read\s*\n\s+contents: read\s*\n\s+packages: write/);
  assert.doesNotMatch(imageBuildWorkflow, /cloud-hosted-rivet2-wrapper/);
  assert.match(verificationWorkflow, /push:\r?\n\s+branches:\r?\n\s+- develop/);
  assert.match(verificationWorkflow, /pull_request:\r?\n\s+branches:\r?\n\s+- develop/);
  assert.doesNotMatch(verificationWorkflow, /codex\/import-studio-server/);
  assert.match(verificationJobs, /node \.yarn\/releases\/yarn-4\.17\.1\.cjs install --immutable --immutable-cache/);
  // check-ci-workflows.mjs owns checkout depth and ordered migration-evidence
  // preparation; this image contract must not prescribe a second history policy.
  assert.match(verificationJobs, /api-tests:[\s\S]*--shard-index \$\{\{ matrix\.shard \}\} --shard-count 4/);
  assert.match(verificationJobs, /host-compatibility:[\s\S]*studio-server:verify:host-compatibility/);
  assert.match(verificationJobs, /repository-contracts:[\s\S]*studio-server:verify:production-cutover/);
  assert.match(verificationJobs, /deployment-contracts:[\s\S]*studio-server:verify:kubernetes/);
  assert.match(verificationJobs, /\n  verify:\n[\s\S]*Require every applicable Studio Server gate/);
  assert.match(packageJson.scripts['studio-server:test'], /studio-server:verify:migration-ledger/);
  assert.equal(packageJson.packageManager, 'yarn@4.17.1');
  assert.equal(packageJson.scripts.preinstall, 'node scripts/checks/check-package-manager.mjs');
  assert.equal(packageJson.scripts['build:all'], 'yarn build');
  assert.equal(packageJson.scripts.prod, undefined);
  assert.match(
    imageBuildWorkflow,
    /SOURCE_TAG: candidate-\$\{\{ github\.sha \}\}-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/,
  );
  assert.match(imageBuildWorkflow, /type=raw,value=\$\{\{ env\.SOURCE_TAG \}\}/);
  assert.match(imageBuildWorkflow, /continue-on-error: true/);
  assert.match(imageBuildWorkflow, /steps\.build\.outcome == 'failure'/);
  assert.match(imageBuildWorkflow, /docker buildx imagetools create/);
  // Normal publication joins component evidence; full HA scenarios remain
  // optional diagnostics and are not the normal image-publication contract.
  assert.match(imageBuildWorkflow, /uses: \.\/\.github\/workflows\/studio-server-finalize-tooling\.yml/);
  assert.match(haScenarioWorkflow, /gate_script=studio-server:verify:kubernetes:managed-live/);
  assert.match(haScenarioWorkflow, /gate_script=studio-server:verify:kubernetes:managed-disruption/);
  assert.ok(imageBuildWorkflow.includes("type=raw,value=latest,enable=${{ github.ref == 'refs/heads/main' }}"));
  assert.doesNotMatch(
    `${imageBuildWorkflow}\n${haScenarioWorkflow}\n${verificationWorkflow}\n${verificationJobs}`,
    /resolve-rivet|RIVET_REPO_|build-contexts|rivet_source|rivet_dependency_metadata|(?:^|\s)wrapper\//m,
  );

  for (const [service, platforms] of [
    ['proxy', 'linux/amd64,linux/arm64'],
    ['web', 'linux/amd64,linux/arm64'],
    ['api', 'linux/amd64'],
    ['executor', 'linux/amd64'],
  ] as const) {
    assert.match(
      imageBuildWorkflow,
      new RegExp(
        `- service: ${service}\\s+dockerfile: deploy/studio-server/images/${service}/Dockerfile\\s+image: ghcr\\.io/valerypopoff/rivet2\\.0-studio-server/${service}\\s+platforms: ${platforms.replace(/\//g, '\\/')}`,
      ),
    );
    if (service !== 'executor')
      assert.ok(prodCompose.includes(`ghcr.io/valerypopoff/rivet2.0-studio-server/${service}`));
  }

  assert.equal(packageJson.scripts['studio-server:prod'], 'node deploy/studio-server/scripts/start-server.mjs prod');
  for (const command of ['prebuilt', 'config', 'services', 'restart', 'custom']) {
    assert.equal(
      packageJson.scripts[`studio-server:prod:${command}`],
      'node deploy/studio-server/scripts/retired-server-launcher.mjs',
    );
  }
  for (const stage of ['dev', 'staging', 'prod']) {
    for (const storage of ['local-storage', 'external-storage']) {
      assert.equal(
        packageJson.scripts[`studio-server:${stage}:${storage}`],
        `node deploy/studio-server/scripts/container-server.mjs ${stage} ${storage}`,
      );
    }
  }
  assert.equal(packageJson.scripts['studio-server:dev'], packageJson.scripts['studio-server:dev:local-storage']);
  assert.equal(
    packageJson.scripts['studio-server:dev:docker'],
    'node deploy/studio-server/scripts/retired-server-launcher.mjs',
  );
  assert.equal(packageJson.scripts['studio-server:dev:down'], `${packageJson.scripts['studio-server:dev']} --stop`);
  assert.equal(packageJson.scripts['studio-server:dev:recreate'], packageJson.scripts['studio-server:dev']);
  assert.match(prodDockerLauncher, /pull proxy web api/);
  assert.match(prodDockerLauncher, /--no-build --force-recreate --remove-orphans --wait/);
  assert.match(prodDockerLauncher, /--build --force-recreate --remove-orphans --wait/);
});

void test('Compose explicitly initializes every writable storage mount before runtime services start', () => {
  type Mount = string | { target: string; read_only?: boolean };
  const { parse } = createRequire(path.join(repoRoot, 'package.json'))('yaml') as {
    parse(contents: string): { services: Record<string, { volumes: Mount[] }> };
  };
  const target = (mount: Mount) =>
    typeof mount === 'string'
      ? mount
          .split(':')
          .reverse()
          .find((part) => part.startsWith('/'))!
      : mount.target;
  for (const [topology, compose, expectedImage] of [
    [
      'production',
      readRepoFile('deploy/studio-server/compose/docker-compose.yml'),
      /image: \$\{RIVET_API_IMAGE:-ghcr\.io\/valerypopoff\/rivet2\.0-studio-server\/api:\$\{RIVET_IMAGE_TAG:-latest\}\}/,
    ],
    ['development', readRepoFile('deploy/studio-server/compose/docker-compose.dev.yml'), /image: node:20-alpine/],
  ] as const) {
    const initializer = composeServiceBlock(compose, 'filesystem-artifacts-init');

    assert.match(initializer, expectedImage, `${topology} initializer image`);
    assert.match(initializer, /user: ['"]0:0['"]/);
    assert.match(initializer, /entrypoint: \[['"]\/bin\/sh['"], ['"]-ec['"]\]/);
    assert.match(initializer, /command:\s*\n\s*- \|/);
    const services = parse(compose).services;
    const initializedTargets = services['filesystem-artifacts-init']!.volumes.map(target);
    const loop = /for directory in\s+([^;]+);\s*do/.exec(initializer);
    assert.ok(loop, `${topology} initializer must own a directory loop`);
    assert.deepEqual(
      loop[1]!.trim().split(/\s+/).sort(),
      initializedTargets.slice().sort(),
      `${topology} loop must initialize every mounted storage directory, independent of order`,
    );
    for (const mount of services.api!.volumes) {
      const destination = target(mount);
      const readOnly = typeof mount === 'string' ? mount.endsWith(':ro') : mount.read_only;
      if (
        !readOnly &&
        (destination.startsWith('/data/') || ['/workflows', '/workflow-recordings'].includes(destination))
      ) {
        assert.ok(initializedTargets.includes(destination), `${topology} initializer must mount ${destination}`);
      }
    }
    assert.ok(initializer.includes('if [ "$$(stat -c \'%u:%g\' "$$directory")" != "10001:10001" ]; then'));
    assert.ok(initializer.includes('find "$$directory" -xdev -exec chown -h 10001:10001 {} +'));
    assert.match(initializer, /RIVET_WORKFLOWS_HOST_PATH.*:\/workflows/);
    assert.match(initializer, /RIVET_WORKFLOW_RECORDINGS_HOST_PATH.*:\/workflow-recordings/);
    assert.match(initializer, /RIVET_RUNTIME_LIBS_HOST_PATH.*:\/data\/runtime-libraries/);
    assert.match(initializer, /- rivet_local_metadata:\/data\/local-metadata/);
    assert.match(initializer, /- rivet_project_bundles:\/data\/project-bundles/);
    assert.match(initializer, /chmod 700 \/data\/project-bundles/);
    assert.match(
      initializer,
      /- type: volume\s+source: rivet_data\s+target: \/data\/rivet-app\s+volume:\s+nocopy: true/,
    );
    assert.match(initializer, /restart: ['"]no['"]/);
    assert.doesNotMatch(initializer, /rivet_workspace|\/workspace/);

    assert.match(
      composeServiceBlock(compose, 'api'),
      /depends_on:[\s\S]*?\n\s*filesystem-artifacts-init:\s*\n\s*condition: service_completed_successfully/,
    );
  }
});

void test('Compose and candidate smoke keep metrics enabled only on the direct API path', () => {
  const composeTopologies = [
    ['production', readRepoFile('deploy/studio-server/compose/docker-compose.yml')],
    ['development', readRepoFile('deploy/studio-server/compose/docker-compose.dev.yml')],
  ] as const;
  const candidateSmoke = readRepoFile('deploy/studio-server/scripts/candidate-image-smoke.mjs');

  for (const [topology, compose] of composeTopologies) {
    assert.match(
      composeServiceBlock(compose, 'api'),
      /RIVET_METRICS_ENABLED=\$\{RIVET_METRICS_ENABLED:-false\}/,
      `${topology} API enables metrics only through the explicit opt-in`,
    );
    assert.doesNotMatch(composeServiceBlock(compose, 'proxy'), /RIVET_METRICS_ENABLED/);
  }

  assert.match(candidateSmoke, /RIVET_METRICS_ENABLED: 'true'/);
  assert.match(
    candidateSmoke,
    /async function assertDirectApiMetrics\([\s\S]*?http:\/\/127\.0\.0\.1:8080\/metrics[\s\S]*?\[\.\.\.composeArgs, 'exec', '-T', 'backend', 'node', '-e', probeScript\]/,
  );
  assert.match(candidateSmoke, /await assertDirectApiMetrics\(composeArgs, env\);/);
});
