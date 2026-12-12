# Preparing a staging release packet

Use the checked-in [preparation command](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/scripts/ci/prepare-qualification-packet.mjs) on the operator host. Prepare once from a clean checkout of the exact remote `main` revision. The operation directory must be new. On Windows, use a protected parent that allows the operator to set a private ACL. On other hosts, use a private parent. Inside the checkout, the destination must be Git-ignored.

Provide a stable, private JSON installation file with this structure. Bring the exact immutable manifest from the last independently verified production installation. Paths are absolute. Update the file when the installation or pinned tool paths change.

```json
{
  "tools": { "helm": "/private/tools/helm", "kubectl": "/private/tools/kubectl" },
  "production": {
    "kubeconfig": "/private/installation/kubeconfig",
    "context": "reviewed-production-context",
    "namespace": "rivet",
    "namespaceUid": "00000000-0000-4000-8000-000000000001",
    "release": "rivet"
  },
  "installedManifest": "/private/installation/installed-release.json"
}
```

Provide the host's read-only GitHub credential through `GITHUB_TOKEN` or `GH_TOKEN`. Do not put credentials on a command line or into a packet. The client checks authenticated artifact metadata and archive digests. It follows the GitHub archive redirect without forwarding the credential, and reads only the expected JSON member. The command checks the ZIP reader before any cluster or GitHub reads. It uses the system `tar.exe` on Windows, the system `tar` on macOS or `unzip` on Linux. Each digest-verified archive is read from a temporary file and removed on success or failure. No archive member is extracted to the filesystem. Run it with the exact Node version from [rollout source contracts](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/.github/workflows/studio-server-source-contracts.yml). That workflow also supplies the local kubectl and Helm version pins.

```sh
yarn node scripts/ci/prepare-qualification-packet.mjs \
  --installation "/private/installation/operator.json" \
  --build <successful-main-Build-Images-run-id> \
  --tooling <successful-main-tooling-publication-run-id> \
  --output "/private/operations/<new-operation>"
```

Omit `--tooling` when the selected application build supplied its own tooling at the current main revision. The command derives both run attempts, checks the compatibility of their committed trees, validates their manifests against the current chart and checks that the production namespace is live and has the expected UID, and reads the manifest digest from the exact deployed Helm revision. It rejects a pending or failed latest revision, a changed revision, or a terminating or replaced namespace. It writes only `RELEASE-PACKET.private.json` to the new operation directory. It never creates a scope, grants approval, changes admission, dispatches a workflow, verifies staging recovery or deploys to production.

Preparation has a five-minute total limit, measured against both wall time and elapsed time.
Git source checks share that limit. Each external tool also keeps its shorter per-command limit
where applicable. Expiry stops preparation and cannot open admission. Inspect any partial
private directory and use a fresh destination after resolving the cause.

### Installation adapter

Before it writes the packet, preparation rereads each distinct selected GitHub run and the remote main revision. A rerun can keep the same run ID and main commit while changing the attempt or its status. Preparation stops if the selected attempt is no longer the successful current one. A change after this check is still handled by the operator's independent live preflight.

Use the [stable Windows host command](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/scripts/ci/run-packet-qualification.mjs) for new packet-backed staging operations. It calls the existing [release operator](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/scripts/ci/qualification-operator.mjs). The operation directory contains data only. Install the trusted site read provider outside it. Do not run copied activation or approval scripts from a previous attempt.

```sh
yarn node scripts/ci/run-packet-qualification.mjs approval-inputs --operation "/private/operations/<new-operation>"
yarn node scripts/ci/run-packet-qualification.mjs prepare --operation "/private/operations/<new-operation>" --reader "/private/installation/read.mjs"
yarn node scripts/ci/run-packet-qualification.mjs execute --operation "/private/operations/<new-operation>" --reader "/private/installation/read.mjs"
yarn node scripts/ci/run-packet-qualification.mjs observe --operation "/private/operations/<original-operation>" --reader "/private/installation/read.mjs"
```

`approval-inputs` only prints release identities. The independent approval owner reviews those exact fields together with the operation, actor, spending, capacity and deadlines, then freezes them in `CAPACITY-WAIT-APPROVAL.private.json` under the existing scope digest. The new entry cannot issue an approval. Keep the qualified installation receipt `CAPACITY-ADOPTION.private.json` with the private operation. Preparation checks the reader's installation identity and live preparation result, rechecks the independent approval, makes a fresh journal directory, and creates `QUALIFICATION-SCOPE.private.json` exclusively. An existing or partially created journal requires inspection. Never replace it to resume.

`execute` requires the independent approval, frozen scope, packet and installation qualification to agree. `observe` requires the original frozen scope, journal and credential access. It can resume a possible original dispatch after the packet and capacity approval have become unavailable. A historical operation without packet binding continues to use its original observation procedure.

**Install the read provider once.** The reviewed private installation entry imports [the checked-in site reader](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/scripts/ci/packet-site-reader.mjs) and calls `await serveQualificationSiteReader({ installation, read, inspectApprovedScope })`. Keep this entry and its dependencies outside the operation directory. The Windows job owner passes the action and the real, absolute operation directory to the entry. Its stdout is private, bounded JSON. Expected read failures return a scrubbed negative reply and a clean exit. A nonzero job-owner exit leaves settlement unconfirmed.

- `installation` is the same protected configuration object used by packet preparation, including the independent installed manifest, namespace UID and tool paths.
- `read(action, { directory, deadline })` supplies the existing site-owned `github-credential`, `installation-identity`, `targets`, `regional-inputs` and `regional-disk-inputs` reads. Preserve the target UID, production exclusion, quota and disk-evidence checks. The installation identity must cover the checked-in command and reader, their security-sensitive dependencies, the private reader and its trusted installation inputs.
- `inspectApprovedScope({ action, scope, directory, deadline })` independently verifies the approved terms, actor, protected configuration and values, staging ownership, production health, closed admission and all past-attempt closure evidence required by the installation. Missing evidence, an unclosed lock or a changed installation must fail. Return `{ requestSha256, activationReady: true }` only after all these checks pass. Computing a hash from the supplied scope alone cannot establish approval or closure.
- The checked-in reader handles release selection. For the proposed and final preflights it reads GitHub and the installed production predecessor afresh and compares the entire result, including immutable artifact IDs and digests, to the approved packet. It cannot approve, change admission, dispatch or reset staging.

**First-use qualification.** The independent [capacity adoption review](staging-capacity-wait-plan.md) runs with admission closed. After independent approval and **before** freezing the scope, its existing bounded Windows job owner calls `readOperatorChild({ entry: installedReaderUrl, action: 'proposed-preflight', operationDirectory: absoluteApprovedOperationDirectory, cwd: reviewedCheckout, context: approvedReviewDeadline })`. Require a settled positive reply for the exact approval digest. This read uses `CAPACITY-WAIT-APPROVAL.private.json` and needs no frozen scope or adoption receipt. It does not create either. Keep the existing parity, elapsed-time, cancellation and settlement gates before the independent owner issues a new installation receipt. Execution uses `full-preflight` against the frozen scope.

An old attempt's private entry checks its own fixed scope and earlier closure chain. Do not repoint it at a successor or copy its adoption receipt. Before enabling the new entry on a real installation, the site owner must bind its independent approval and closure checks to the **last actual staging attempt**, verify settlement or an authorized recovery and the current live predecessor, and qualify the resulting installation identity for the approved successor. If those protected facts are unavailable, observation of the existing journal remains available and a new attempt stays blocked.

When one build supplies both artifacts, their source commit and run attempt must match even when the preflight returns separate receipts. In addition to its ordinary checks, the live installation preflight supplies three comparisons:

- `installedManifestDigest` identifies the release currently installed in production.
- `publicationManifestDigest` identifies the selected application's published build manifest before this staging qualification.
- `releaseSources.tooling.publicationDigest` identifies the verified tooling publication, including when the application build supplied its own tooling.

The operator compares all three with the approved packet before admission. Never replace a live preflight response with a prepared receipt. Existing journal observation remains available even if local preparation files are lost.

If preparation fails, check the selected revision, successful run attempts, tool pins, immutable artifact availability, production namespace UID, installed manifest and destination ownership. No GitHub or Kubernetes write is possible from this command. An existing or partially created private directory is not reused or deleted. Inspect it and choose a fresh destination. A successfully prepared packet still needs independent approval, fresh live preflight, hosted staging qualification and protected production preflight.

### First rollout using this operator

The December 4 local validation exercised both hosted entry points with synthetic artifacts. A second successful attempt under the approved GitHub run ID was rejected before either entry wrote output. The Windows process-owner test exercised the installed-reader interface, including a failed protected site check. The retained-staging tests covered a container restart or Pod termination after a zero-work reading.

These tests do not establish that a particular staging installation can be reused. Before the first dispatch, bind the installed reader to the **most recent** staging operation and its verified closure or reset. A reset receipt for an earlier attempt cannot close a later one. Keep the scope, protected installation identity and evidence in the private operation directory. Record the successful hosted staging run and its publication before selecting it for protected production preflight.

When changing candidate-readiness diagnostics, run the native provider suite with the workflow's pinned Node, kubectl and Helm. Its rendered-chart rollback case must still report `insufficient-headroom` when the candidate cannot carry the old workers' accepted runs. For CLI tests that read their own generated receipts, also run the repository-wide `yarn test:style` used by Build.
