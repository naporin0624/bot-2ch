import { isRFC3339, parseInstant } from '../../packages/domain/src/ui-spec/instant';

/** The time an option gives, or undefined unless it is RFC 3339: without a zone it would be read in the zone of this machine. */
export const timeOf = (text: string): number | undefined => (isRFC3339(text) ? parseInstant(text) : undefined);
