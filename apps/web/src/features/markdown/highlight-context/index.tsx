import { type ReactNode, createContext, use } from 'react';
import type { CodeHighlighter } from '../highlight/highlighter';

const CodeHighlighterContext = createContext<CodeHighlighter | undefined>(undefined);

/** The code highlighter for the posts below (the thread page gives the one made for this isolate / page). */
export const CodeHighlighterProvider = ({ highlighter, children }: { readonly highlighter: CodeHighlighter; readonly children: ReactNode }) => (
  <CodeHighlighterContext value={highlighter}>{children}</CodeHighlighterContext>
);

/** Undefined outside a provider: code blocks then stay plain. */
export const useCodeHighlighter = (): CodeHighlighter | undefined => use(CodeHighlighterContext);
