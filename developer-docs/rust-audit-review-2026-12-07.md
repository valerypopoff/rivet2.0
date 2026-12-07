# Rust audit repair: December 7, 2026

Develop Build `47790428495/1`, source `12fdd64d4`, rejected two new
`serde_json` advisories. This is independent of Studio Server's retained
recovery diagnostic; no server runtime dependency changed.

The unfiltered local audit reproduced both findings against `serde_json
1.0.154` with RustSec database commit
`c3bc49d6e15567a54597cb9be2abb292001b7f6e`:

- [RUSTSEC-2026-0649](https://raw.githubusercontent.com/RustSec/advisory-db/main/crates/serde_json/RUSTSEC-2026-0649.md): deserializing `RawValue` from a map can skip JSON validation.
- [RUSTSEC-2026-0650](https://raw.githubusercontent.com/RustSec/advisory-db/main/crates/serde_json/RUSTSEC-2026-0650.md): crafted input can bypass the nesting limit when parsing a `Value`.

Both were published on December 6 and are fixed in `1.0.157`. The desktop's
direct dependency now requires at least that compatible patch, and its lockfile
pins the Cargo-resolved version and checksum. Other package versions and
dependency edges are unchanged. Locked Cargo metadata accepts this minimal
update; unrelated resolver churn from `cargo update` was not retained.

The existing zero-exception policy remains intact. The fresh unfiltered audit,
policy checker and configured audit pass with zero vulnerabilities. Six existing
allowed warnings remain; this is not a claim of a warning-free dependency tree.
Evidence is in `.data/ci-release-delivery-12fdd/rust-audit-{before,final}.json`.
The initial policy check fails on both IDs; the repaired check accepts the same
policy without new ignores.

The clean local Studio Server profile does not run Cargo's live advisory feed.
For this delivery, run that existing audit separately before pushing, including
both the unfiltered policy check and the configured audit from the native app
directory. A previously green pinned source profile cannot establish freshness
of an external advisory database.

All 10 native locked tests pass, including the real JSON bundle and evaluation
store consumers. Locked Cargo metadata also accepts the unchanged dependency
edges. Their evidence is in `rust-native-tests.{json,log}` and
`cargo-metadata.json` in the same local evidence directory.

The final committed-source pre-push gate and the replacement develop checks
must pass before advancing to main. Preserve the already verified
packaged recovery evidence; this dependency-only desktop repair does not justify
another focused Kubernetes diagnostic.
