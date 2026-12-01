import prettyMs from 'pretty-ms';

/** Shared display policy; storage and conditions retain numeric milliseconds. */
export function formatRunActivityDuration(durationMs: number): string {
  return prettyMs(Math.max(0, durationMs), { keepDecimalsOnWholeSeconds: true, secondsDecimalDigits: 2 });
}
