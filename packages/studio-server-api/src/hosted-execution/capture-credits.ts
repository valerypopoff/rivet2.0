import { readSync, writeSync } from 'node:fs';

export const CAPTURE_CREDIT_FRAME_BYTES = 24;
const quantum = 1024 * 1024;
const countBase = 65536;
// Requests pack byte/count credits; replies carry only the grant bit (0 or 1).
export const packCaptureCredit = (bytes: number, captures: number) => {
  if (
    !Number.isSafeInteger(bytes) ||
    bytes < 0 ||
    !Number.isSafeInteger(captures) ||
    captures < 0 ||
    captures >= countBase
  )
    throw new Error('Invalid capture credit amount.');
  return bytes * countBase + captures;
};
export const unpackCaptureCredit = (value: number) => ({
  bytes: Math.floor(value / countBase),
  captures: value % countBase,
});
export type CaptureCreditFrame = { root: number; sequence: number; value: number };
export function encodeCaptureCredit(frame: CaptureCreditFrame): Buffer {
  const bytes = Buffer.alloc(CAPTURE_CREDIT_FRAME_BYTES);
  [frame.root, frame.sequence, frame.value].forEach((value, index) => {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid capture credit frame.');
    bytes.writeBigUInt64BE(BigInt(value), index * 8);
  });
  return bytes;
}
export function decodeCaptureCredit(bytes: Buffer): CaptureCreditFrame {
  if (bytes.length !== CAPTURE_CREDIT_FRAME_BYTES) throw new Error('Invalid capture credit frame.');
  const values = [0, 8, 16].map((offset) => Number(bytes.readBigUInt64BE(offset)));
  if (values.some((value) => !Number.isSafeInteger(value))) throw new Error('Invalid capture credit frame.');
  return { root: values[0]!, sequence: values[1]!, value: values[2]! };
}

/** Only the execution process blocks. The API answers one bounded numeric
 * credit request without running callbacks or serializing application data. */
export class ChildCaptureCredits {
  #sequence = 0;
  #granted = 0;
  #captures = 0;
  constructor(
    private readonly fd: number,
    private readonly root: () => number | undefined,
  ) {}
  resize(totalBytes: number, captures: number): boolean {
    const wanted = totalBytes || captures ? Math.ceil(Math.max(1, totalBytes) / quantum) * quantum : 0;
    if (wanted === this.#granted && captures === this.#captures) return true;
    const root = this.root();
    if (!root) throw new Error('A recording credit needs an active execution owner.');
    const sequence = ++this.#sequence;
    const request = encodeCaptureCredit({ root, sequence, value: packCaptureCredit(wanted, captures) });
    for (let offset = 0; offset < request.length; ) {
      const count = writeSync(this.fd, request, offset, request.length - offset);
      if (!count) throw new Error('Capture credit owner disconnected.');
      offset += count;
    }
    const bytes = Buffer.alloc(CAPTURE_CREDIT_FRAME_BYTES);
    for (let offset = 0; offset < bytes.length; ) {
      const count = readSync(this.fd, bytes, offset, bytes.length - offset, null);
      if (!count) throw new Error('Capture credit owner disconnected.');
      offset += count;
    }
    const reply = decodeCaptureCredit(bytes);
    if (reply.root !== root || reply.sequence !== sequence || ![0, 1].includes(reply.value))
      throw new Error('Capture credit acknowledgement does not match.');
    if (reply.value) {
      this.#granted = wanted;
      this.#captures = captures;
    }
    return reply.value === 1;
  }
}
