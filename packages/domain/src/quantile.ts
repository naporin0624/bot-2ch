const bySize = (values: readonly number[]): readonly number[] => values.toSorted((a, b) => a - b);

/** The value `share` of the way up, by nearest rank: always one of the values. */
export const percentileOf = (values: readonly number[], share: number): number | undefined => bySize(values)[Math.ceil(values.length * share) - 1];

/** The mean of the two in the middle when their number is even. */
export const medianOf = (values: readonly number[]): number | undefined => {
  const middle = bySize(values).slice(Math.ceil(values.length / 2) - 1, Math.floor(values.length / 2) + 1);
  return values.length === 0 ? undefined : middle.reduce((sum, value) => sum + value, 0) / middle.length;
};
