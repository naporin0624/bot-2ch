import { line } from 'd3-shape';
import { scaleLinear } from 'd3-scale';
import { tickLabels } from '../_chart-svg/compact-number';
import { labelWidth } from '../_chart-svg/label-width';
import { LABEL_GAP } from '../_chart-svg/plot-layout';
import { spanFactor } from '../_chart-svg/span-factor';
import { angledTimeAxis, FLAT_LABEL_BASELINE, ROTATED_LABEL_OFFSET, rotatedMargin, type TimeAxis, type XLabelAngle } from '../_chart-svg/time-axis';
import { formatZoned } from '../_chart-svg/zone';

export type LinePoint = { readonly t: number; readonly v: number };
export type LineSeries = { readonly name: string; readonly points: readonly LinePoint[] };
type ChartTable = { readonly columns: readonly string[]; readonly rows: readonly (readonly string[])[] };

export const LINE_LAYOUT = { width: 340, height: 220, left: 40, right: 12, top: 12, bottom: 26 } as const;

type LineLayout = { readonly width: number; readonly height: number; readonly left: number; readonly right: number; readonly top: number; readonly bottom: number };

type LineModel = {
  readonly layout: LineLayout;
  readonly xTicks: TimeAxis['ticks'];
  readonly xLabelAngle: number;
  /** Where each x label is anchored vertically (its baseline when flat, its rotation point when turned). */
  readonly xLabelY: number;
  readonly yTicks: readonly { readonly y: number; readonly label: string }[];
  readonly lines: readonly {
    readonly path: string;
    readonly dots: readonly { readonly x: number; readonly y: number }[];
  }[];
};

const extent = (values: readonly number[]): readonly [number, number] => (values.length === 0 ? [0, 1] : [Math.min(...values), Math.max(...values)]);

const widen = ([low, high]: readonly [number, number]): readonly [number, number] => (low === high ? [low - 1, high + 1] : [low, high]);

/** The left margin widens only for y labels that would not fit in it. */
const leftFor = (labels: readonly string[]): number => Math.max(LINE_LAYOUT.left, Math.ceil(Math.max(0, ...labels.map(labelWidth)) + LABEL_GAP));

const lineLayout = (left: number, angle: number, depth: number): LineLayout => {
  if (angle === 0) return { ...LINE_LAYOUT, left };
  const bottom = rotatedMargin(depth);
  return { ...LINE_LAYOUT, left, bottom, height: LINE_LAYOUT.height - LINE_LAYOUT.bottom + bottom };
};

type LineInput = { readonly series: readonly LineSeries[]; readonly timeZone: string; readonly xLabelAngle?: XLabelAngle | undefined };

/** The y ticks and their labels, before the plot has a height: the widest label decides the left margin. */
const valueAxis = (points: readonly LinePoint[]) => {
  const [low, high] = widen(extent(points.map((point) => point.v)));
  const factor = spanFactor(low, high);
  const values = scaleLinear()
    .domain([low * factor, high * factor])
    .nice(4);
  const format = values.tickFormat(4);
  const ticks = values.ticks(4);
  const tickValues = ticks.map((tick) => tick / factor);
  return { factor, values, ticks, labels: tickLabels(tickValues, format) ?? tickValues.map(format) };
};

export const lineModel = ({ series, timeZone, xLabelAngle = 'auto' }: LineInput): LineModel => {
  const points = series.flatMap((one) => one.points);
  const { factor, values, ticks, labels } = valueAxis(points);
  const left = leftFor(labels);
  const angled = angledTimeAxis({
    timeZone,
    domain: points.length === 0 ? undefined : extent(points.map((point) => point.t)),
    range: [left, LINE_LAYOUT.width - LINE_LAYOUT.right],
    bounds: [0, LINE_LAYOUT.width],
    requested: xLabelAngle,
  });
  const { axis } = angled;
  const layout = lineLayout(left + angled.shift, angled.angle, angled.depth);
  const { height, top, bottom } = layout;
  const scale = values.range([height - bottom, top]);
  const y = (value: number): number => scale(value * factor);
  const path = line<{ readonly x: number; readonly y: number }>()
    .x((dot) => dot.x)
    .y((dot) => dot.y);
  return {
    layout,
    xTicks: axis.ticks,
    xLabelAngle: angled.angle,
    xLabelY: height - bottom + (angled.angle === 0 ? FLAT_LABEL_BASELINE : ROTATED_LABEL_OFFSET),
    yTicks: ticks.map((tick, index) => ({ y: scale(tick), label: labels[index] ?? '' })),
    lines: series.map((one) => {
      const dots = one.points.map((point) => ({ x: axis.x(point.t), y: y(point.v) }));
      return { path: path(dots) ?? '', dots };
    }),
  };
};

type TableInput = { readonly series: readonly LineSeries[]; readonly timeZone: string; readonly unit?: string | undefined };

const withUnit = (name: string, unit: string | undefined): string => (unit === undefined ? name : `${name} (${unit})`);

const timeBySeries = ({ series, timeZone, unit }: TableInput, instants: readonly number[]): ChartTable => {
  const valueMaps = series.map((one) => new Map(one.points.map((point) => [point.t, point.v])));
  return {
    columns: ['時刻', ...series.map((one) => withUnit(one.name, unit))],
    rows: instants.map((instant) => [
      formatZoned(timeZone, instant),
      ...valueMaps.map((values) => {
        const found = values.get(instant);
        return found === undefined ? '—' : String(found);
      }),
    ]),
  };
};

const POINT_COLUMNS = 3;

const pointByPoint = ({ series, timeZone, unit }: TableInput): ChartTable => ({
  columns: ['系列', '時刻', withUnit('値', unit)],
  rows: series.flatMap(({ name, points }) => points.toSorted((a, b) => a.t - b.t).map(({ t, v }) => [name, formatZoned(timeZone, t), String(v)])),
});

const repeatsTime = ({ points }: LineSeries): boolean => new Set(points.map((point) => point.t)).size < points.length;

/** Time x series, or one point per row when most of those cells would be blank or one cell would have to hold two values. */
export const lineTable = (input: TableInput): ChartTable => {
  const points = input.series.flatMap((one) => one.points);
  const instants = [...new Set(points.map((point) => point.t))].toSorted((a, b) => a - b);
  const wideCells = instants.length * (input.series.length + 1);
  return wideCells > points.length * POINT_COLUMNS || input.series.some(repeatsTime) ? pointByPoint(input) : timeBySeries(input, instants);
};

export const lineLegend = (series: readonly LineSeries[]) => series.map((one, colorIndex) => ({ name: one.name, colorIndex }));
