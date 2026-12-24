import { useEventChartPreference } from './useEventChartPreference';
import { useMemo, useState } from 'react';
import { components, type MultiValueProps } from '@atlaskit/select';
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  Rectangle,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { EventTimeBucket } from '../../studio-server-shared/workflow-events-types';
import { chartValueLabels } from './chartValueLabels';
import { SegmentedControl, SegmentedControlButton } from './SegmentedControl';
import { WorkflowEventPicker, type WorkflowEventOption } from './WorkflowEventSelect';
import { chartTimeline, type EventChart } from '../../studio-server-shared/workflow-events-charts';
import { useEventChartValue } from './useEventChartValue';

export const eventSeriesColors = ['#72b5ff', '#ffb454', '#63d7b0', '#c4a0ff', '#ff849d', '#f4dc77'];
type TimelineSeries = WorkflowEventOption & { colorIndex?: number };
const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumSignificantDigits: 4 });

function SeriesLabel(props: MultiValueProps<TimelineSeries, true>) {
  return (
    <components.MultiValue
      {...props}
      removeProps={{ ...props.removeProps, 'aria-label': `Remove ${props.data.label}` }}
    >
      <span title={props.data.label}>
        <i style={{ background: eventSeriesColors[props.data.colorIndex ?? props.index] }} />
        {props.children}
      </span>
    </components.MultiValue>
  );
}

export function EventTimeline({ chart, bucket }: { chart: EventChart; bucket: EventTimeBucket }) {
  const { series, rows, axis, compressed } = useMemo(
    () => chartTimeline(chart.points, bucket, chart.orderedSeries, chart.emptyPeriods),
    [chart.points, bucket, chart.orderedSeries, chart.emptyPeriods],
  );
  const [pick, setPick] = useState<{ visible: readonly WorkflowEventOption[] } | { hidden: string[] }>();
  const [columns, setColumns] = useEventChartPreference('columns', !!chart.orderedSeries);
  // Comparisons fit every series and have unique names. Keep their source order
  // and include newly added series even if the viewer hid an earlier one.
  let selected: readonly TimelineSeries[] | undefined;
  if (chart.orderedSeries && pick && 'hidden' in pick) {
    selected = series.filter((s) => !pick.hidden.includes(s.label));
  } else if (!chart.orderedSeries && pick && 'visible' in pick) {
    // A dashboard refresh can reuse an ordinal series ID for a different group.
    selected = pick.visible.filter((p) => series.some((s) => s.value === p.value && s.label === p.label));
  }
  function chooseSeries(next: readonly WorkflowEventOption[]) {
    if (!next.length) return setPick(undefined);
    if (!chart.orderedSeries) return setPick({ visible: next });
    const shown = new Set(next.map((s) => s.label));
    setPick({ hidden: series.filter((s) => !shown.has(s.label)).map((s) => s.label) });
  }
  const visible: readonly TimelineSeries[] = selected?.length ? selected : series.slice(0, eventSeriesColors.length);
  const canUseColumns = !chart.dates && (rows.length > 1 || !!chart.orderedSeries);
  const bars = canUseColumns && columns;
  const axisColor = 'var(--grey-light)';
  const dates = chart.dates;
  const chartValue = useEventChartValue(dates);
  // Fixed internal keys keep property paths and untrusted group names out of Recharts accessors.
  const lines = visible.map((s, i) => ({
    dataKey: 'v' + i,
    stroke: eventSeriesColors[s.colorIndex ?? i]!,
    name: s.label || chart.metric,
  }));
  const data: Record<string, string | number | null>[] = rows.map(({ label, values }) => ({
    label,
    ...Object.fromEntries(visible.map((s, i) => [lines[i]!.dataKey, values.get(s.value)?.value ?? null])),
  }));
  const labels = dates ? [] : chartValueLabels(data, lines, chartValue, bars);
  return (
    <>
      <div className="event-chart-tools">
        <span>
          {axis}
          {series.length === 1 && series[0]!.label && ' · ' + series[0]!.label}
        </span>
        {canUseColumns && (
          <SegmentedControl label="Chart type">
            <SegmentedControlButton selected={!bars} onClick={() => setColumns(false)}>
              Lines
            </SegmentedControlButton>
            <SegmentedControlButton selected={bars} onClick={() => setColumns(true)}>
              Columns
            </SegmentedControlButton>
          </SegmentedControl>
        )}
      </div>
      {series.length > 1 && (
        <div className="event-chart-series">
          <WorkflowEventPicker<true>
            aria-label="Chart series"
            isMulti
            isSearchable
            isClearable={false}
            closeMenuOnSelect={false}
            options={series}
            value={visible}
            isOptionDisabled={() => visible.length >= eventSeriesColors.length}
            components={{ MultiValue: SeriesLabel }}
            onChange={chooseSeries}
          />
          {series.length > visible.length && (
            <span>
              {visible.length} of {series.length} series{!selected?.length && ' · Largest absolute result peaks'}
              {visible.length === eventSeriesColors.length && ' · Remove one to add another'}
              {selected?.length ? (
                <button type="button" onClick={() => setPick(undefined)}>
                  Reset series
                </button>
              ) : null}
            </span>
          )}
        </div>
      )}
      <div className="event-chart-plot">
        <ResponsiveContainer width="100%" height={255} minWidth={0}>
          <ComposedChart
            data={data}
            margin={{ top: labels.length ? 24 : 12, right: 14, bottom: 4, left: dates ? 0 : 16 }}
            accessibilityLayer
          >
            <CartesianGrid vertical={false} stroke="rgba(255,255,255,0.1)" strokeDasharray="4 4" />
            <XAxis
              dataKey="label"
              stroke={axisColor}
              fontSize={11}
              tickLine={false}
              minTickGap={22}
              tickMargin={9}
              axisLine={false}
              interval="preserveStartEnd"
            />
            <YAxis
              stroke={axisColor}
              fontSize={11}
              tickLine={false}
              axisLine={false}
              width="auto"
              allowDecimals={dates || chart.points.some((point) => !Number.isInteger(point.value))}
              domain={dates ? ['dataMin', 'dataMax'] : ['auto', 'auto']}
              tickFormatter={(v: number) => (dates ? chartValue(v) : compact.format(v))}
            />
            {!dates && <ReferenceLine y={0} stroke="#677383" ifOverflow={bars ? 'extendDomain' : 'discard'} />}
            <Tooltip
              cursor={bars ? { fill: 'rgba(255,255,255,.05)' } : { stroke: '#7d8997' }}
              isAnimationActive={false}
              content={({ active, activeIndex }) => {
                const row = rows[Number(activeIndex)];
                if (!active || !row?.values.size) return null;
                return (
                  <div className="event-chart-tooltip">
                    <strong>{row.label}</strong>
                    {visible.map((s, i) => {
                      const point = row.values.get(s.value);
                      return (
                        <div key={s.value}>
                          <span style={{ color: lines[i]!.stroke }}>{s.label || chart.metric}</span>
                          <div className="event-chart-reading">
                            <strong>{point ? chartValue(point.value) : '—'}</strong>
                            {point?.detail && <small>{point.detail}</small>}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              }}
            />
            {lines.map((line, i) =>
              bars ? (
                <Bar
                  key={line.dataKey}
                  dataKey={line.dataKey}
                  name={line.name}
                  fill={line.stroke}
                  // Recharts discards zero-height bars before labeling unless given an explicit shape.
                  shape={labels[i] && <Rectangle />}
                  label={labels[i]}
                  maxBarSize={48}
                  radius={3}
                  isAnimationActive={false}
                />
              ) : (
                <Line
                  key={line.dataKey}
                  {...line}
                  label={labels[i]}
                  strokeWidth={2}
                  dot={{ r: rows.length > 80 ? 1.3 : 3, fill: line.stroke, strokeWidth: 0 }}
                  activeDot={{ r: 5 }}
                  connectNulls={false}
                  isAnimationActive={false}
                />
              ),
            )}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      {compressed && (
        <div className="event-chart-note">
          Gaps between reported periods are compressed. Missing values are left blank.
        </div>
      )}
    </>
  );
}
