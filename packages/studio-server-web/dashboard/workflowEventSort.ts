import type { SortDirection } from '../../studio-server-shared/workflow-events-presentation';

const labels = new Intl.Collator(undefined, { numeric: true });

// Compare significant digits without rounding long IDs or fractional values to a JS number.
function sortKey(value: unknown) {
  if (value == null) return null;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(text);
  if (!match) {
    // An ISO field can mix offsets and fractional precision. Keep sub-millisecond digits.
    const instant = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.(\d{1,9}))?(?:Z|[+-]\d\d:\d\d)$/.exec(text);
    if (!instant) return text;
    const time = Date.parse(text);
    return Number.isFinite(time)
      ? new Date(time).toISOString().slice(0, 19) + '.' + (instant[1] ?? '').padEnd(9, '0') + 'Z'
      : text;
  }
  const [, minus, whole = '', fraction = '', exponent = '0'] = match;
  const digits = (whole + fraction).replace(/^0+/, '');
  const magnitude = digits.length - fraction.length + Number(exponent);
  if (!Number.isSafeInteger(magnitude)) return text;
  return { sign: !digits ? 0 : minus ? -1 : 1, magnitude, digits };
}

// Compute each key once, preserve ties and keep missing values last in either direction.
export function sortEventRows<T>(rows: T[], value: (row: T) => unknown, direction: SortDirection): T[] {
  const sign = direction === 'ascending' ? 1 : -1;
  return rows
    .map((row) => ({ row, key: sortKey(value(row)) }))
    .sort(({ key: a }, { key: b }) => {
      if (a == null || b == null) return Number(a == null) - Number(b == null);
      if (typeof a === 'string') return sign * (typeof b === 'string' ? labels.compare(a, b) : 1);
      if (typeof b === 'string') return -sign;
      if (a.sign !== b.sign) return sign * (a.sign - b.sign);
      if (!a.sign) return 0;
      const width = Math.max(a.digits.length, b.digits.length);
      const order = a.magnitude - b.magnitude || a.digits.padEnd(width, '0').localeCompare(b.digits.padEnd(width, '0'));
      return sign * a.sign * order;
    })
    .map(({ row }) => row);
}
