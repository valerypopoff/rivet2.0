import { readFile } from 'node:fs/promises';

export function isMissingLinuxProcess(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOENT' || code === 'ESRCH';
}

/** /proc can disappear before open (ENOENT) or during read (ESRCH). Neither
 * proves that a process group or its detached descendants have settled. */
export async function readLinuxProcessIdentity(
  pid: number,
  readStat: (file: string) => Promise<string> = (file) => readFile(file, 'utf8'),
): Promise<{ state: string; birth: string; group: number } | undefined> {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Invalid Linux process PID.');
  let stat: string;
  try {
    stat = await readStat(`/proc/${pid}/stat`);
  } catch (error) {
    if (isMissingLinuxProcess(error)) return undefined;
    throw error;
  }
  const fields = stat
    .slice(stat.lastIndexOf(')') + 2)
    .trim()
    .split(/\s+/);
  const [state] = fields;
  const group = Number(fields[2]);
  const birth = fields[19];
  if (
    !state ||
    !/^[A-Za-z]$/.test(state) ||
    !Number.isSafeInteger(group) ||
    group <= 0 ||
    !birth ||
    !/^\d+$/.test(birth)
  )
    throw new Error('Invalid Linux process identity.');
  return { state, birth, group };
}
