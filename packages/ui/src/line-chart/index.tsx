import { ChartFrame, chartSeriesColor } from '../chart-frame';
import { LABEL_GAP } from '../_chart-svg/plot-layout';
import * as styles from '../_chart-svg/styles.css';
import type { XLabelAngle } from '../_chart-svg/time-axis';
import { XTickLabel } from '../_chart-svg/x-tick-label';
import { lineLegend, lineModel, lineTable, type LineSeries } from './scale';

export type LineChartProps = {
  readonly title: string;
  readonly unit?: string | undefined;
  readonly series: readonly LineSeries[];
  readonly timeZone: string;
  /** Degrees to turn the time labels, or `auto` (default): turn only when flat labels would overlap. */
  readonly xLabelAngle?: XLabelAngle | undefined;
};

export const LineChart = ({ title, unit, series, timeZone, xLabelAngle }: LineChartProps): React.JSX.Element => {
  const model = lineModel({ series, timeZone, xLabelAngle });
  const { width, height, left, right } = model.layout;
  return (
    <ChartFrame title={title} legend={lineLegend(series)} table={lineTable({ series, timeZone, unit })}>
      {/* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- an inline <svg> has no native img role */}
      <svg role="img" aria-label={title} viewBox={`0 0 ${width} ${height}`} className={styles.svg}>
        {model.yTicks.map((tick) => (
          <g key={tick.label}>
            <line x1={left} x2={width - right} y1={tick.y} y2={tick.y} className={styles.gridLine} />
            <text x={left - LABEL_GAP} y={tick.y} textAnchor="end" dominantBaseline="middle" className={styles.tickText}>
              {tick.label}
            </text>
          </g>
        ))}
        {model.xTicks.map((tick) => (
          <XTickLabel key={tick.at} x={tick.x} y={model.xLabelY} label={tick.label} anchor={tick.anchor} angle={model.xLabelAngle} />
        ))}
        {model.lines.map((one, colorIndex) => (
          <g
            // oxlint-disable-next-line react/no-array-index-key -- series have no id; the order is the identity
            key={colorIndex}
            stroke={chartSeriesColor(colorIndex)}
            fill={chartSeriesColor(colorIndex)}
          >
            <path d={one.path} fill="none" strokeWidth={2} strokeLinejoin="round" />
            {one.dots.map((dot, position) => (
              <circle
                // oxlint-disable-next-line react/no-array-index-key -- points may share a time; the order is the identity
                key={position}
                cx={dot.x}
                cy={dot.y}
                r={3}
                stroke="none"
              />
            ))}
          </g>
        ))}
      </svg>
    </ChartFrame>
  );
};
