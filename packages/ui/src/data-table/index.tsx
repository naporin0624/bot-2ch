import { useId } from 'react';
import { scrollSideways } from '../scroll-box';
import * as styles from './styles.css';

type Align = 'start' | 'end';
type Cell = string | number;

export type DataTableProps = {
  readonly title: string;
  /** A column without `align` goes to the end when all its cells are numbers. */
  readonly columns: readonly { readonly label: string; readonly align?: Align | undefined }[];
  readonly rows: readonly (readonly Cell[])[];
};

const alignmentsOf = ({ columns, rows }: Pick<DataTableProps, 'columns' | 'rows'>): readonly Align[] =>
  columns.map(({ align }, index) => align ?? (rows.every((row) => typeof row[index] === 'number') ? 'end' : 'start'));

const Row = ({ cells, alignments }: { readonly cells: readonly Cell[]; readonly alignments: readonly Align[] }): React.JSX.Element => (
  <tr>
    {cells.map((cell, position) => (
      <td
        // oxlint-disable-next-line react/no-array-index-key -- a static table in order; cells have no identity of their own
        key={position}
        className={styles.cell}
        data-align={alignments[position]}
      >
        {cell}
      </td>
    ))}
  </tr>
);

export const DataTable = ({ title, columns, rows }: DataTableProps): React.JSX.Element => {
  const titleID = useId();
  const alignments = alignmentsOf({ columns, rows });
  return (
    <div className={styles.root}>
      <div id={titleID} className={styles.title}>
        {title}
      </div>
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the arrow keys only scroll the box, which WebKit does not do itself */}
      <section
        aria-labelledby={titleID}
        className={styles.scrollBox}
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the keyboard can scroll the box only while it has focus
        tabIndex={0}
        onKeyDown={scrollSideways}
      >
        <table aria-labelledby={titleID} className={styles.table}>
          <thead>
            <tr>
              {columns.map(({ label }, position) => (
                <th
                  // oxlint-disable-next-line react/no-array-index-key -- a static table in order; labels may repeat
                  key={position}
                  scope="col"
                  className={styles.headCell}
                  data-align={alignments[position]}
                >
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((cells, position) => (
              <Row
                // oxlint-disable-next-line react/no-array-index-key -- a static table in order; rows may repeat
                key={position}
                cells={cells}
                alignments={alignments}
              />
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
};
