// No imports of old launchers: rejection must happen before Docker, stores or
// host directories are touched. Historical helpers remain for migration tests.
console.error(
  'This Rivet Server launch mode is retired. Use yarn studio-server:dev for Docker or yarn studio-server:dev:kubernetes-test for local Kubernetes. For hosted releases see developer-docs/studio-server/release.md. PostgreSQL and S3-compatible storage are required. Export existing data with the previous release before upgrading. This command does not migrate or delete it.',
);
process.exitCode = 1;
