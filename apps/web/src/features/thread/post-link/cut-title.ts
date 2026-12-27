/** A half-width character is 1 unit, any other 2, so a unit is about half of the font size. */
const unitsOf = (char: string): number => (char < '\u1100' ? 1 : 2);

export type CutTitle = { readonly kind: 'whole'; readonly text: string } | { readonly kind: 'cut'; readonly head: string; readonly rest: string };

/** Cuts a title to at most `maxUnits`. */
export const cutTitle = (title: string, maxUnits: number): CutTitle => {
  const chars = Array.from(title);
  const { kept } = chars.reduce<{ readonly units: number; readonly kept: number }>(
    (acc, char) => {
      const units = acc.units + unitsOf(char);
      return { units, kept: units <= maxUnits ? acc.kept + 1 : acc.kept };
    },
    { units: 0, kept: 0 },
  );
  if (kept === chars.length) return { kind: 'whole', text: title };
  const head = chars.slice(0, kept).join('').trimEnd();
  return { kind: 'cut', head, rest: title.slice(head.length) };
};
