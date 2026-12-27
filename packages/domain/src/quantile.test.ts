import { describe, expect, it } from 'vitest';
import { medianOf, percentileOf } from './quantile';

describe('medianOf', () => {
  it.each([
    ['the middle value, by size', [100, 9, 20], 20],
    ['the mean of the two in the middle', [4, 1, 3, 10], 3.5],
    ['the only value', [7], 7],
    ['nothing without values', [], undefined],
  ])('is %s', (_, values, median) => {
    expect(medianOf(values)).toBe(median);
  });
});

describe('percentileOf', () => {
  it.each([
    ['the 9th of 10', [10, 1, 2, 3, 4, 5, 6, 7, 8, 9], 9],
    ['rounded up to a value that is there', [30, 10, 20], 30],
    ['the only value', [7], 7],
    ['nothing without values', [], undefined],
  ])('is %s', (_, values, p90) => {
    expect(percentileOf(values, 0.9)).toBe(p90);
  });
});
