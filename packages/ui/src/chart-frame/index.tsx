import { useId, type ReactNode } from 'react';
import { ScrollBox } from '../scroll-box';
import * as styles from './styles.css';

const SERIES_SLOTS = [1, 2, 3, 4, 5, 6, 7, 8] as const;

type SeriesSlot = (typeof SERIES_SLOTS)[number];

/** 0-based series index to the 1-based chart.series.N slot; wraps after eight. */
const seriesSlot = (index: number): SeriesSlot => SERIES_SLOTS[((index % SERIES_SLOTS.length) + SERIES_SLOTS.length) % SERIES_SLOTS.length] ?? 1;

/** The CSS colour of series `index`, for SVG attributes (`stroke`, `fill`). */
export const chartSeriesColor = (index: number): string => `var(--colors-chart-series-${seriesSlot(index)})`;

export type ChartFrameProps = {
  readonly title: string;
  /** `marker` is the outline of the series' point shape around 0,0, drawn in place of the square swatch. */
  readonly legend: readonly { readonly name: string; readonly colorIndex: number; readonly marker?: string }[];
  readonly table: { readonly columns: readonly string[]; readonly rows: readonly (readonly string[])[] };
  readonly children: ReactNode;
};

type Legend = ChartFrameProps['legend'];
type ValueTable = ChartFrameProps['table'];

const Swatch = ({ colorIndex, marker }: { readonly colorIndex: number; readonly marker: string | undefined }): React.JSX.Element =>
  marker === undefined ? (
    <span aria-hidden="true" data-series={seriesSlot(colorIndex)} className={styles.swatch} />
  ) : (
    <svg aria-hidden="true" focusable="false" viewBox="-8 -8 16 16" className={styles.marker}>
      <path d={marker} fill={chartSeriesColor(colorIndex)} />
    </svg>
  );

const LegendList = ({ legend }: { readonly legend: Legend }): React.JSX.Element | null =>
  legend.length === 0 ? null : (
    <ul aria-label="凡例" className={styles.legendRoot}>
      {legend.map((entry, position) => (
        <li
          // oxlint-disable-next-line react/no-array-index-key -- static table/legend rendered in order; entries have no identity of their own
          key={position}
          className={styles.legendItem}
        >
          <Swatch colorIndex={entry.colorIndex} marker={entry.marker} />
          {entry.name}
        </li>
      ))}
    </ul>
  );

const ValueRows = ({ rows }: { readonly rows: ValueTable['rows'] }): React.JSX.Element => (
  <tbody>
    {rows.map((row, rowPosition) => (
      <tr
        // oxlint-disable-next-line react/no-array-index-key -- static table/legend rendered in order; entries have no identity of their own
        key={rowPosition}
      >
        {row.map((value, position) => (
          <td
            // oxlint-disable-next-line react/no-array-index-key -- static table/legend rendered in order; entries have no identity of their own
            key={position}
            className={styles.cell}
          >
            {value}
          </td>
        ))}
      </tr>
    ))}
  </tbody>
);

const ValueTableView = ({ title, table }: { readonly title: string; readonly table: ValueTable }): React.JSX.Element => (
  <table className={styles.table}>
    <caption className={styles.tableCaption}>{title}</caption>
    <thead>
      <tr>
        {table.columns.map((column, position) => (
          <th
            // oxlint-disable-next-line react/no-array-index-key -- static table/legend rendered in order; entries have no identity of their own
            key={position}
            scope="col"
            className={styles.headCell}
          >
            {column}
          </th>
        ))}
      </tr>
    </thead>
    <ValueRows rows={table.rows} />
  </table>
);

export const ChartFrame = ({ title, legend, table, children }: ChartFrameProps): React.JSX.Element => {
  const titleID = useId();
  return (
    <figure aria-labelledby={titleID} className={styles.root}>
      <figcaption id={titleID} className={styles.title}>
        {title}
      </figcaption>
      <div className={styles.plotRoot}>{children}</div>
      <LegendList legend={legend} />
      <details className={styles.details}>
        <summary className={styles.summary}>値を表で見る</summary>
        <ScrollBox label={`${title}の値`} className={styles.tableRoot}>
          <ValueTableView title={title} table={table} />
        </ScrollBox>
      </details>
    </figure>
  );
};
