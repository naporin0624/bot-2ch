import { scaleUtc } from 'd3-scale';
import { shiftToZone } from './zone';

const DAY = 86_400_000;
const YEAR = 365 * DAY;
const MINUTE = 60_000;
const TICK_COUNT = 3;
const MIN_SPAN = 5 * MINUTE;

type Anchor = 'start' | 'middle' | 'end';
type Tick = { readonly at: number; readonly x: number; readonly label: string; readonly anchor: Anchor };

// Upper bound of a 12 unit tabular digit; keeps edge labels inside the viewBox.
const CHAR_WIDTH = 7;

export type TimeAxis = {
  readonly x: (instant: number) => number;
  readonly ticks: readonly Tick[];
};

type TimeAxisInput = {
  readonly timeZone: string;
  /** `undefined` when there is no data: nothing to tick. */
  readonly domain: readonly [number, number] | undefined;
  readonly range: readonly [number, number];
  /** The viewBox extent the labels must stay inside. */
  readonly bounds: readonly [number, number];
};

const pad = (value: number): string => String(value).padStart(2, '0');

const anchorOf = (x: number, label: string, [low, high]: readonly [number, number]): Anchor => {
  const half = (label.length * CHAR_WIDTH) / 2;
  if (x - half < low) return 'start';
  return x + half > high ? 'end' : 'middle';
};

type LabelForm = 'clock' | 'dateAndClock' | 'fullDate';

/** The shortest form that no two ticks of the domain share: from a day up a time can come back, from a year up a month and a day. */
const formFor = (span: number): LabelForm => {
  if (span >= YEAR) return 'fullDate';
  return span >= DAY ? 'dateAndClock' : 'clock';
};

const labelOf = (shifted: Date, form: LabelForm): string => {
  const clock = `${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`;
  const date = `${pad(shifted.getUTCMonth() + 1)}/${pad(shifted.getUTCDate())}`;
  switch (form) {
    case 'clock':
      return clock;
    case 'dateAndClock':
      return `${date} ${clock}`;
    case 'fullDate':
      return `${shifted.getUTCFullYear()}/${date}`;
    default: {
      const _exhaustive: never = form;
      return _exhaustive;
    }
  }
};

/** At least MIN_SPAN wide, so ticks are never closer than a minute and labels stay distinct. */
const padded = ([from, to]: readonly [number, number]): readonly [number, number] => {
  const missing = Math.max(0, MIN_SPAN - (to - from));
  return [from - missing / 2, to + missing / 2];
};

/** Ticks come from `scaleUtc` over instants shifted by the zone offset, so every process agrees. */
export const timeAxis = ({ timeZone, domain, range, bounds }: TimeAxisInput): TimeAxis => {
  const [start, end] = padded(domain ?? [0, MIN_SPAN]);
  const scale = scaleUtc()
    .domain([shiftToZone(timeZone, start), shiftToZone(timeZone, end)])
    .range([...range]);
  const form = formFor(end - start);
  return {
    x: (instant) => scale(shiftToZone(timeZone, instant)),
    ticks:
      domain === undefined
        ? []
        : scale.ticks(TICK_COUNT).map((tick) => {
            const label = labelOf(tick, form);
            return { at: tick.getTime(), x: scale(tick), label, anchor: anchorOf(scale(tick), label, bounds) };
          }),
  };
};

/** Angles a bot may ask for; `auto` picks the smallest one that keeps neighbouring labels apart. */
export const X_LABEL_ANGLES = [0, 30, 45, 60, 90] as const;
export type XLabelAngle = (typeof X_LABEL_ANGLES)[number] | 'auto';
type Angle = (typeof X_LABEL_ANGLES)[number];

// Height of one 12 unit text line, and the clear space kept between neighbouring labels.
const LINE_HEIGHT = 12;
const GAP = 2;
const FLAT_GAP = 4;

const radians = (angle: Angle): number => (angle * Math.PI) / 180;
const widthOf = (label: string): number => label.length * CHAR_WIDTH;

const flatExtent = ({ x, label, anchor }: Tick): readonly [number, number] => {
  const width = widthOf(label);
  if (anchor === 'start') return [x, x + width];
  return anchor === 'end' ? [x - width, x] : [x - width / 2, x + width / 2];
};

const pairs = (ticks: readonly Tick[]): readonly (readonly [Tick, Tick])[] => ticks.slice(1).map((tick, index) => [ticks[index] as Tick, tick]);

/** Parallel rotated labels stay apart when the perpendicular distance between them fits a text line. */
const clears = (ticks: readonly Tick[], angle: Angle): boolean =>
  pairs(ticks).every(([left, right]) =>
    angle === 0 ? (flatExtent(left)[1] as number) + FLAT_GAP <= (flatExtent(right)[0] as number) : (right.x - left.x) * Math.sin(radians(angle)) >= LINE_HEIGHT + GAP,
  );

export const labelAngleFor = (ticks: readonly Tick[], requested: XLabelAngle): Angle => (requested === 'auto' ? (X_LABEL_ANGLES.find((angle) => clears(ticks, angle)) ?? 90) : requested);

/** Room the labels need below the axis line: one text line flat, the rotated longest label otherwise. */
export const labelDepth = (ticks: readonly Tick[], angle: Angle): number => {
  const longest = Math.max(0, ...ticks.map((tick) => widthOf(tick.label)));
  if (angle === 0 || longest === 0) return LINE_HEIGHT;
  return longest * Math.sin(radians(angle)) + LINE_HEIGHT * Math.cos(radians(angle));
};

/** How far the rotated labels (end-anchored at their tick, hanging down-left, half a line thick each side) cross the left bound. */
export const labelLeftOverflow = (ticks: readonly Tick[], angle: Angle, bound: number): number =>
  angle === 0 ? 0 : Math.max(0, ...ticks.map((tick) => bound - (tick.x - widthOf(tick.label) * Math.cos(radians(angle)) - (LINE_HEIGHT / 2) * Math.sin(radians(angle)))));

/** Rotated labels hang from this far below the axis line; flat ones sit on a baseline this far below. */
export const ROTATED_LABEL_OFFSET = 6;
export const FLAT_LABEL_BASELINE = 16;
const LABEL_TAIL = 4;

export type AngledAxis = { readonly axis: TimeAxis; readonly angle: Angle; readonly shift: number; readonly depth: number };

/** Picks the angle, then moves the range right until no rotated label leaves the left bound (a few passes). */
export const angledTimeAxis = (input: TimeAxisInput & { readonly requested: XLabelAngle }): AngledAxis => {
  const settle = (shift: number, pass: number): AngledAxis => {
    const axis = timeAxis({ ...input, range: [input.range[0] + shift, input.range[1]] });
    const angle = labelAngleFor(axis.ticks, input.requested);
    const overflow = labelLeftOverflow(axis.ticks, angle, input.bounds[0]);
    if (overflow > 0 && pass < 3) return settle(shift + Math.ceil(overflow), pass + 1);
    const ticks = angle === 0 ? axis.ticks : axis.ticks.map((tick) => ({ ...tick, anchor: 'end' as const }));
    return { axis: { ...axis, ticks }, angle, shift, depth: labelDepth(axis.ticks, angle) };
  };
  return settle(0, 0);
};

/** Space below the axis line the labels need (flat keeps the caller's own margin). */
export const rotatedMargin = (depth: number): number => Math.ceil(ROTATED_LABEL_OFFSET + depth + LABEL_TAIL);
