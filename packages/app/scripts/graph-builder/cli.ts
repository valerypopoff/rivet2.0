import { Console } from 'node:console';
import { Writable } from 'node:stream';
import { EvaluationInputError, runGraphBuilderEvaluationCommand } from './runner.js';

const args = process.argv.slice(2);
if (args.includes('--help')) {
  process.stdout
    .write(`yarn evaluate:graph-builder [--model provider:id] [--reasoning level] [--fixture id ...] [--trials n] [--holdout | --editing [--samples name]]
  Previews the evaluation by default. Repeat --fixture to select public cases.
  Reasoning uses the editor model options and defaults to the provider setting.
  --editing runs the separate public editing benchmark. --samples saves eligible before/after pairs locally.
  --holdout runs the complete pinned private suite with aggregate results only.
  Providers include openai, anthropic, google and custom (requires --base-url).
  Sending requests requires --live, --model, --max-calls and RIVET_GRAPH_BUILDER_EVAL_API_KEY.
`);
} else {
  // SDK warnings and graph diagnostics can contain raw model data. Only the
  // allowlisted JSON report and fixed command errors may leave this process.
  globalThis.console = new Console(
    new Writable({
      write(_chunk, _encoding, done) {
        done();
      },
    }),
  );
  const send = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error('No active evaluation run');
  };
  const cancel = new AbortController();
  process.once('SIGINT', () => cancel.abort());
  process.once('SIGTERM', () => cancel.abort());
  try {
    const report = await runGraphBuilderEvaluationCommand(args, {
      getKey: () => process.env.RIVET_GRAPH_BUILDER_EVAL_API_KEY,
      send,
      signal: cancel.signal,
    });
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    if (
      report.status === 'stopped' ||
      (report.status === 'completed' &&
        report.thresholds &&
        Object.values(report.thresholds).some((gate) => gate.status !== 'pass'))
    )
      process.exitCode = 1;
  } catch (error) {
    const message =
      error instanceof EvaluationInputError
        ? error.message
        : 'Evaluation failed. Check the command options, built packages and Graph Builder assets.';
    process.stderr.write(message + '\n');
    process.exitCode = 1;
  }
}
