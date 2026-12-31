// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { labelAngleFor, labelDepth, labelLeftOverflow, timeAxis } from './time-axis';

const HOUR = 3_600_000;
const START = Date.UTC(2026, 11, 20, 0, 0, 0);

const axisOf = (timeZone: string, span: number) => timeAxis({ timeZone, domain: [START, START + span], range: [0, 600], bounds: [0, 600] });
const labels = (timeZone: string, span: number) => axisOf(timeZone, span).ticks.map((tick) => tick.label);

describe('timeAxis', () => {
  it('labels ticks with wall-clock time of the display zone', () => {
    expect(labels('Asia/Tokyo', 6 * HOUR)).toEqual(['09:00', '12:00', '15:00']);
  });

  it('adds the date once the domain spans more than a day', () => {
    const multi = labels('Asia/Tokyo', 3 * 24 * HOUR);
    expect(multi.length).toBeGreaterThan(1);
    expect(multi.every((label) => /^\d\d\/\d\d \d\d:\d\d$/.test(label))).toBe(true);
  });

  it('tells both ends of a midnight-to-midnight day apart', () => {
    const midnight = Date.UTC(2026, 11, 20);
    const day = timeAxis({ timeZone: 'UTC', domain: [midnight, midnight + 24 * HOUR], range: [0, 600], bounds: [0, 600] }).ticks.map((tick) => tick.label);
    expect([day[0], day.at(-1)]).toEqual(['12/20 00:00', '12/21 00:00']);
  });

  it('names the year and drops the clock once the domain spans a year', () => {
    const over = (from: number, to: number) => timeAxis({ timeZone: 'UTC', domain: [from, to], range: [0, 600], bounds: [0, 600] }).ticks.map((tick) => tick.label);
    expect(over(Date.UTC(2023, 3, 1), Date.UTC(2026, 11, 1))).toEqual(['2024/01/01', '2025/01/01', '2026/01/01']);
    expect(over(Date.UTC(2026, 0, 1), Date.UTC(2027, 0, 1))[0]).toBe('2026/01/01');
    expect(over(Date.UTC(2026, 0, 1), Date.UTC(2026, 11, 31))[0]).toBe('01/01 00:00');
  });

  it('keeps labels distinct for a 30 second domain', () => {
    const short = labels('Asia/Tokyo', 30_000);
    expect(short.length).toBeGreaterThan(0);
    expect(new Set(short).size).toBe(short.length);
  });

  it('keeps labels distinct for a zero-width domain', () => {
    const point = timeAxis({ timeZone: 'Asia/Tokyo', domain: [START, START], range: [0, 600], bounds: [0, 600] });
    expect(new Set(point.ticks.map((tick) => tick.label)).size).toBe(point.ticks.length);
    expect(point.x(START)).toBe(300);
    expect(point.ticks.every((tick) => Number.isFinite(tick.x))).toBe(true);
  });

  it('has no ticks when there is no data', () => {
    expect(timeAxis({ timeZone: 'Asia/Tokyo', domain: undefined, range: [0, 600], bounds: [0, 600] }).ticks).toEqual([]);
  });

  it('gives each tick its instant as an identity', () => {
    const ticks = axisOf('Asia/Tokyo', 6 * HOUR).ticks;
    expect(new Set(ticks.map((tick) => tick.at)).size).toBe(ticks.length);
  });

  it('gives the same ticks under any process time zone', () => {
    const before = process.env.TZ;
    process.env.TZ = 'America/New_York';
    const inNewYork = labels('Asia/Tokyo', 6 * HOUR);
    process.env.TZ = 'UTC';
    const inUTC = labels('Asia/Tokyo', 6 * HOUR);
    process.env.TZ = before;
    expect(inNewYork).toEqual(inUTC);
  });

  it('maps the domain ends to the range ends', () => {
    const axis = timeAxis({ timeZone: 'Asia/Tokyo', domain: [START, START + 6 * HOUR], range: [10, 610], bounds: [0, 620] });
    expect([axis.x(START), axis.x(START + 6 * HOUR)]).toEqual([10, 610]);
  });

  it('anchors edge ticks inward and middle ticks centred', () => {
    const ticks = axisOf('Asia/Tokyo', 6 * HOUR).ticks;
    expect(ticks.map((tick) => [tick.label, tick.anchor])).toEqual([
      ['09:00', 'start'],
      ['12:00', 'middle'],
      ['15:00', 'end'],
    ]);
  });

  it('keeps every label inside the bounds in both label forms', () => {
    const charWidth = 7;
    for (const span of [6 * HOUR, 3 * 24 * HOUR, 7 * 24 * HOUR]) {
      for (const tick of axisOf('Asia/Tokyo', span).ticks) {
        const width = tick.label.length * charWidth;
        const left = tick.anchor === 'start' ? tick.x : tick.anchor === 'end' ? tick.x - width : tick.x - width / 2;
        expect(left).toBeGreaterThanOrEqual(0);
        expect(left + width).toBeLessThanOrEqual(600);
      }
    }
  });
});

describe('labelAngleFor (auto picks the smallest angle that stops overlap)', () => {
  const tick = (x: number, label: string) => ({ at: x, x, label, anchor: 'middle' as const });

  it('returns a fixed angle as given', () => {
    expect(labelAngleFor([tick(50, '09:00'), tick(60, '10:00')], 45)).toBe(45);
    expect(labelAngleFor([tick(50, '09:00'), tick(300, '10:00')], 90)).toBe(90);
  });

  it('keeps 0 when horizontal labels do not touch', () => {
    expect(labelAngleFor([tick(50, '09:00'), tick(150, '12:00'), tick(250, '15:00')], 'auto')).toBe(0);
  });

  it('rotates the least that clears overlapping labels', () => {
    // 11-char labels (77 units) 60 apart overlap flat; 60 * sin(30°) = 30 ≥ 12 + 2 clears at 30°.
    expect(labelAngleFor([tick(60, '12/20 09:00'), tick(120, '12/20 12:00')], 'auto')).toBe(30);
    // 20 apart: 20 * sin(45°) = 14.1 ≥ 14 clears at 45°, not at 30° (10).
    expect(labelAngleFor([tick(60, '12/20 09:00'), tick(80, '12/20 12:00')], 'auto')).toBe(45);
  });

  it('falls back to 90 when nothing clears', () => {
    expect(labelAngleFor([tick(60, '12/20 09:00'), tick(65, '12/20 12:00')], 'auto')).toBe(90);
  });

  it('keeps 0 for zero or one tick', () => {
    expect(labelAngleFor([], 'auto')).toBe(0);
    expect(labelAngleFor([tick(60, '12/20 09:00')], 'auto')).toBe(0);
  });
});

describe('labelDepth (vertical room below the axis)', () => {
  const tick = (label: string) => ({ at: 0, x: 0, label, anchor: 'middle' as const });

  it('is one text line when flat', () => {
    expect(labelDepth([tick('12/20 09:00')], 0)).toBe(12);
  });

  it('grows with the longest label and the angle', () => {
    expect(labelDepth([tick('09:00'), tick('12/20 09:00')], 90)).toBeCloseTo(77, 5);
    expect(labelDepth([tick('12/20 09:00')], 30)).toBeCloseTo(77 * 0.5 + 12 * Math.cos(Math.PI / 6), 5);
  });

  it('is one text line when there are no ticks', () => {
    expect(labelDepth([], 45)).toBe(12);
  });
});

describe('labelLeftOverflow (a rotated label hangs left of its tick)', () => {
  const tick = (x: number, label: string) => ({ at: x, x, label, anchor: 'middle' as const });

  it('is 0 when flat or when every rotated label stays right of the bound', () => {
    expect(labelLeftOverflow([tick(10, '12/20 09:00')], 0, 0)).toBe(0);
    expect(labelLeftOverflow([tick(200, '12/20 09:00')], 45, 0)).toBe(0);
  });

  it('is how far the worst rotated label crosses the bound', () => {
    // 77 * cos(60°) = 38.5 left of x = 30, plus half a text line turned: 6 * sin(60°) ≈ 5.2 → ≈ 13.7 past 0.
    expect(labelLeftOverflow([tick(30, '12/20 09:00'), tick(200, '12/20 12:00')], 60, 0)).toBeCloseTo(8.5 + 6 * Math.sin(Math.PI / 3), 5);
  });
});
