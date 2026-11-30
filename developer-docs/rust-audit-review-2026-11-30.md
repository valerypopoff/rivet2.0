# Rust audit review: November 30, 2026

**Historical review; all seven exceptions below have now been removed.** The
desktop migration resolves h2 0.4.21 and ZIP 9.9.0; the real application lockfile
passes the unfiltered audit with zero vulnerabilities. Its zero-exception policy
still rejects new findings and filtered reports. See the
[migration qualification status](./desktop-http-updater-migration-plan.md) for
remaining installed-update and platform release gates. The original decisions
below are retained as a record, not active waivers.

The requested maintenance review retains exactly the seven existing exceptions:
one for `h2 0.3.27` and six for `zip 0.6.6`. Each expires at the end of
**December 7, 2026 UTC**: the checker fails from **December 8 at 04:00 Tbilisi**.
This extends the previous cutoff by one week. It does not patch the crates or
certify the desktop as free of these vulnerabilities.

The authoritative per-advisory reasons and dates live in
[rust-audit-exceptions.json](../security/rust-audit-exceptions.json). The
[checker](../scripts/checks/check-rust-audit-exceptions.mjs) still rejects expired,
stale, undocumented and new findings, and h2/ZIP dependency identities/consumers
outside the reviewed scope. The [Cargo ignores](../packages/app/src-tauri/.cargo/audit.toml)
contain the same seven IDs. Both audit passes remain required. Application
dependencies, features, updater signature checks and endpoint execution behavior
are preserved.

## Current dependency and source evidence

The fresh unfiltered audit used RustSec database commit
`05e4504a7e156a2c313ce29dd5b4c15cd76ce1dc` and reported exactly these seven
findings. The live crates.io registry still lists `tauri 1.8.3`, `h2 0.3.27`
and `zip 0.6.6` as the latest non-yanked stable releases in their compatible
lines. Advisory fixes require `h2 >=0.4.16` and `zip >=9` (`>=9.0.5` for 0548).
Those releases cannot satisfy the current Tauri 1 dependency constraints.

`cargo tree --locked --offline --target x86_64-pc-windows-msvc -i h2` confirms
Tauri 1.8.3 uses reqwest 0.11.27 / hyper 0.14.32 / h2 0.3.27. The equivalent
ZIP feature tree confirms Tauri is the sole consumer and enables no ZIP features;
in particular `aes-crypto` remains disabled.

The checker also enforces the reviewed HTTP chain: registry h2 0.3.27 is consumed
only by Hyper 0.14.32 and reqwest 0.11.27; Hyper is consumed only by Hyper-TLS 0.5.0
and reqwest; Hyper-TLS only by reqwest; reqwest only by Tauri 1.8.3. Every identity
is checksum-pinned. An extra version or consumer, changed source/checksum, or
missing/different h2 version in the audit report fails the exception policy.
This enforces the review boundary; it does not mitigate the accepted h2 risk.

The cached crate archives for Tauri, ZIP, h2, hyper and reqwest matched their
Cargo.lock SHA-256 checksums. The inspected unpacked manifests matched the
archives byte for byte. Tauri's updater/extractor and ZIP's reader also matched
their archived sources. The existing policy continues pinning:

- `tauri 1.8.3`: `3ae1f57c291a6ab8e1d2e6b8ad0a35ff769c9925deb8a89de85425ff08762d0c`
- `zip 0.6.6`: `760394e246e4c28189f19d488c058bf16f564016aefac5d32bb1f3b51d5e9261`

Tauri's `src/updater/core.rs` verifies the downloaded archive signature before
installation. Its Windows branch uses ZIP; macOS/Linux updater branches use tar.
Its `src/api/file/extract.rs` uses `ZipArchive::by_index` and `name_raw` in its own
regular-file/directory copy loop, rather than ZIP's bulk/stream extraction APIs.
The Unix permission branch is not compiled on Windows. Rivet's registered native
commands expose project-bundle reads and tar plugin extraction, with no ZIP
extraction command. The ordinary Settings update UI uses the Pages download flow;
the legacy signed updater remains enabled and is still included in this review.

## Per-advisory decision

| Advisory | Current exposure and decision |
| --- | --- |
| [0258: empty HTTP/2 DATA frames](https://rustsec.org/advisories/RUSTSEC-2026-0258.html) | **Residual desktop risk accepted temporarily.** A malicious HTTP/2 peer may exhaust memory or cause a panic. Signature verification occurs after download and does not mitigate transport processing. Native package-plugin HTTP requests also use Tauri's client. This is not an unreachable-code exception. |
| [0367: privileged Unix permissions](https://rustsec.org/advisories/RUSTSEC-2026-0367.html) | The ZIP updater runs on Windows; its Unix permission-setting branch is absent there. macOS/Linux updates use tar. Retain the narrow exception. |
| [0368: symlink creation](https://rustsec.org/advisories/RUSTSEC-2026-0368.html) | The described symlink-creation path is absent from the pinned ZIP version. Tauri's updater creates regular files/directories after signature verification. Retain the narrow exception. |
| [0369: permissions through symlinks](https://rustsec.org/advisories/RUSTSEC-2026-0369.html) | Tauri uses its own Windows copy loop, with no Unix permission branch or ZIP bulk/stream extraction call. Retain the narrow exception. |
| [0429: symlink allocation abort](https://rustsec.org/advisories/RUSTSEC-2026-0429.html) | The symlink-target allocation described by the advisory is absent from ZIP 0.6.6. The updater also avoids the affected bulk extraction entry point. Retain the narrow exception. |
| [0545: unauthenticated AES plaintext](https://rustsec.org/advisories/RUSTSEC-2026-0545.html) | AES support is disabled, and the updater reads without a password. Retain the narrow exception. |
| [0548: conflicting ZIP header names](https://rustsec.org/advisories/RUSTSEC-2026-0548.html) | Tauri uses central-directory entries throughout its copy loop, without switching to streaming/local-header extraction. Retain the narrow exception. |

These decisions concern the exact desktop dependency chain. They do not extend to
Studio Server uploads, another ZIP consumer/version, newly enabled ZIP features,
unsigned updates or arbitrary archive extraction. HTTPS and updater signatures
are preserved; neither is claimed to fix h2's transport-level denial of service.

## Verification and removal work

Run the fresh unfiltered audit before the configured audit:

```sh
cargo audit --json --file packages/app/src-tauri/Cargo.lock > artifacts/rust-audit-unfiltered.json
node scripts/checks/check-rust-audit-exceptions.mjs --audit-report artifacts/rust-audit-unfiltered.json
```

The first command intentionally exits nonzero while the seven findings remain;
preserve its JSON and check the policy. Then run `cargo audit --no-fetch` from
`packages/app/src-tauri`, and the maintained `check-rust-audit-exceptions.test.mjs`
suite. Validate that the actual policy passes after the old December 1 cutoff
and fails at the new December 8 cutoff, using a child-process clock fixture;
never change the host clock or add a CI expiry bypass.

The policy requires Cargo's explicit unfiltered settings (no ignored advisories,
OS/architecture filters or severity threshold). The report's `count` and `found`
must agree with its vulnerability list. CI preserves unexpected scanner exits;
only normal status 0/1 proceeds to policy validation, followed by the configured
audit. Do not restore `|| true` around the scanner.

Local verification on November 30 passed all 44 maintained policy tests, the
fresh-report policy check, configured Cargo audit, JavaScript audit and full
repository style checks. Four child-clock probes confirmed that the previous
policy rejects all seven at December 1 UTC, the reviewed policy passes that
instant and its inclusive December 7 expiry, and all seven are rejected at
December 8 UTC. Permanent child-process clock tests additionally cover the final
valid UTC millisecond and the first rejected instant in both UTC and Tbilisi.
No production clock override or expiry bypass was added.

Reassessment reproduced the initial h2 scope gap using the real seven-exception
policy: a changed vulnerable h2 version and an extra native HTTP consumer both
passed. Regression tests now reject those changes, including indirect consumers
through Hyper, Hyper-TLS and reqwest. ZIP and h2 use one lockfile parser and scope
validator. All 44 policy cases share one temporary-fixture/CLI runner, including
cleanup when fixture setup fails and clock preloads confined to the child. The
seven exception IDs, expiry dates, dependency lockfile and desktop/server
behavior are unchanged.

Adjacent checks reproduced two further gaps: a real Cargo report filtered to
Windows still passed as "unfiltered", and the workflow hid statuses 2 and 143
after valid JSON was emitted. The checker now rejects filtered, missing-setting
and inconsistent-summary reports. Bash probes of the actual workflow step prove
normal statuses 0/1 proceed while 2/143 fail before policy validation. Regression
cases retain acceptance of a complete empty report and the current seven-finding
report. The normal warning policy, exception scope/expiry and desktop signing
and deployment safeguards are unchanged.

Commit preparation additionally runs `yarn prettier:check` and
`actionlint -shellcheck= -pyflakes= .github/workflows/build.yml` alongside the
policy/CI contract checks. Local checks do not replace a successful hosted run
after a future push.

Before the next expiry, replace the legacy Tauri HTTP/updater dependency chain
with patched supported dependencies, or perform another explicit scoped review
of only findings that remain. A Tauri 2 migration needs its own compatibility,
desktop packaging, HTTP/plugin, signed updater and OS-specific acceptance checks.
Do not force incompatible crate versions, disable the updater/HTTP capabilities,
or broaden audit ignores to meet a date. Keep this migration separate from
Studio Server endpoint performance and functionality.

The [desktop HTTP/updater migration plan](./desktop-http-updater-migration-plan.md)
defines the permanent removal work, candidate supported packages, old-client
update compatibility, persisted-state checks and native release gates. It is
planned work, not an implemented fix or another exception renewal.
