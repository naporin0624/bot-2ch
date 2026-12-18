import { createShikiPrimitive } from '@shikijs/core';
import { createJavaScriptRegexEngine } from '@shikijs/engine-javascript';
import css from '@shikijs/langs/css';
import diff from '@shikijs/langs/diff';
import go from '@shikijs/langs/go';
import html from '@shikijs/langs/html';
import javascript from '@shikijs/langs/javascript';
import json from '@shikijs/langs/json';
import jsx from '@shikijs/langs/jsx';
import markdown from '@shikijs/langs/markdown';
import python from '@shikijs/langs/python';
import rust from '@shikijs/langs/rust';
import shellscript from '@shikijs/langs/shellscript';
import sql from '@shikijs/langs/sql';
import toml from '@shikijs/langs/toml';
import tsx from '@shikijs/langs/tsx';
import typescript from '@shikijs/langs/typescript';
import yaml from '@shikijs/langs/yaml';
import glsl from '@shikijs/langs/glsl';
import wgsl from '@shikijs/langs/wgsl';
import githubDark from '@shikijs/themes/github-dark';
import githubLight from '@shikijs/themes/github-light';
import type { RegexEngine, ShikiPrimitive } from '@shikijs/types';

/** The theme names Shiki registers for the two variants. */
export const SHIKI_THEMES = { light: 'github-light', dark: 'github-dark' } as const;

/** The regex target is pinned so workerd and every browser compile the same patterns (`auto` could pick
 * different flags, so different tokens, and SSR would not match hydration). ES2018 runs all 18 grammars. */
export const ENGINE_OPTIONS = { target: 'ES2018' } as const;

/** The highlighter for post code blocks: fine-grained grammars, no WASM. */
export const createPostShiki = (engine: RegexEngine = createJavaScriptRegexEngine(ENGINE_OPTIONS)): ShikiPrimitive =>
  createShikiPrimitive({
    themes: [githubLight, githubDark],
    langs: [typescript, tsx, javascript, jsx, json, shellscript, python, go, rust, html, css, sql, yaml, toml, diff, markdown, wgsl, glsl],
    engine,
  });
