// The info string of a fence is bot input: only names in this allowlist reach Shiki, so an unknown or hostile name
// keeps the plain rendering. Aliases are spelled out here instead of trusting Shiki's own alias table.

export const LANGUAGES = ['typescript', 'tsx', 'javascript', 'jsx', 'json', 'shellscript', 'python', 'go', 'rust', 'html', 'css', 'sql', 'yaml', 'toml', 'diff', 'markdown', 'wgsl', 'glsl'] as const;

export type Language = (typeof LANGUAGES)[number];

const ALIASES: readonly (readonly [string, Language])[] = [
  ['ts', 'typescript'],
  ['mts', 'typescript'],
  ['cts', 'typescript'],
  ['js', 'javascript'],
  ['mjs', 'javascript'],
  ['cjs', 'javascript'],
  ['jsonc', 'json'],
  ['sh', 'shellscript'],
  ['shell', 'shellscript'],
  ['bash', 'shellscript'],
  ['zsh', 'shellscript'],
  ['console', 'shellscript'],
  ['py', 'python'],
  ['golang', 'go'],
  ['rs', 'rust'],
  ['htm', 'html'],
  ['yml', 'yaml'],
  ['md', 'markdown'],
  ['patch', 'diff'],
  ['vert', 'glsl'],
  ['frag', 'glsl'],
];

const BY_NAME: ReadonlyMap<string, Language> = new Map<string, Language>([...LANGUAGES.map((language) => [language, language] as const), ...ALIASES]);

const PREFIX = 'language-';

const isStringList = (value: unknown): value is readonly string[] => Array.isArray(value) && value.every((item) => typeof item === 'string');

/** The language of a fenced `code` element, from its hast `className` (`language-<info>`, as remark-rehype writes it). */
export const languageOf = (className: unknown): Language | undefined => {
  if (!isStringList(className)) return undefined;
  const name = className.find((item) => item.startsWith(PREFIX))?.slice(PREFIX.length);
  return name === undefined ? undefined : BY_NAME.get(name.toLowerCase());
};
