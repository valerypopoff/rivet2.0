import { usePlotArea, useYAxisScale, type LabelProps } from 'recharts';

type Series<T> = { dataKey: keyof T & string; stroke: string; yAxisId?: string };

export function chartValueLabels<T>(
  rows: readonly T[],
  series: readonly Series<T>[],
  format: (value: number) => string,
  columns = false,
) {
  if (rows.length * series.length > 32) return [];
  return series.map(({ dataKey }, line) => (
    <PointLabel key={dataKey} rows={rows} series={series} format={format} columns={columns} line={line} />
  ));
}

type PointLabelProps<T> = Pick<LabelProps, 'viewBox' | 'index' | 'value'> & {
  rows: readonly T[];
  series: readonly Series<T>[];
  format: (value: number) => string;
  columns: boolean;
  line: number;
};

function PointLabel<T>({ viewBox, index, value, rows, series, format, columns, line }: PointLabelProps<T>) {
  const plot = usePlotArea();
  // Only the two cost lines have separate axes. Compare other readings in screen coordinates.
  const peerScale = useYAxisScale(series.length === 2 ? series[1 - line]?.yAxisId : undefined);
  if (!plot || !viewBox || !('x' in viewBox) || index == null || typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }

  // Keep each label on its side of the midpoint between adjacent buckets, even at the plot edges.
  const bucketWidth = plot.width / Math.max(1, columns ? rows.length : rows.length - 1);
  const spacing = columns && series.length > 1 ? viewBox.width + 4 : bucketWidth;
  // Reserve room for two digits plus padding, then check longer values individually.
  if (spacing < 20) return null;
  const center = viewBox.x + viewBox.width / 2;
  const text = format(value);
  const halfWidth = (text.length * 7 + 6) / 2;
  const left = Math.max(plot.x - 4, center - spacing / 2) + halfWidth;
  const right = Math.min(plot.x + plot.width + 4, center + spacing / 2) - halfWidth;
  if (left > right) return null;
  const x = Math.max(left, Math.min(center, right));

  let y = viewBox.y + Math.min(0, viewBox.height) - 10;
  const row = rows[index];
  if (!columns && row && peerScale) {
    let crowdedAbove = false;
    let crowdedBelow = false;
    series.forEach(({ dataKey }, i) => {
      const other = row[dataKey];
      if (i === line || typeof other !== 'number') return;
      const position = peerScale(other);
      if (position == null) return;
      const distance = position - viewBox.y;
      if (distance < 0 || (distance === 0 && i < line)) crowdedAbove ||= distance > -24;
      else crowdedBelow ||= distance < 44;
    });
    if (crowdedAbove) {
      // Moving below the point also needs room for the next line's label above it.
      y = viewBox.y + 18;
      if (crowdedBelow || y > plot.y + plot.height - 2) return null;
    }
  }
  return (
    <text
      className="chart-value-label"
      x={x}
      y={y}
      textAnchor="middle"
      pointerEvents="none"
      fontSize={11}
      fontWeight={600}
      fill={series[line]!.stroke}
      stroke="#202329"
      strokeWidth={3}
      paintOrder="stroke"
    >
      {text}
    </text>
  );
}
