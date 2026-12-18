// C0 controls, DEL, C1 controls, zero-width characters and bidi controls: they can disguise a shown name.
// oxlint-disable-next-line no-control-regex -- matching control characters is the point
const INVISIBLE_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g;

export const removeInvisibleCharacters = (text: string): string => text.replace(INVISIBLE_CHARACTERS, '');
