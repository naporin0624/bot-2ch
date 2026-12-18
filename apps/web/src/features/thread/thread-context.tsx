import type { ThreadID } from '@bot-2ch/domain/model';
import { type ReactNode, createContext, use, useMemo } from 'react';

// The thread a `>>N` anchor points into, and how to move to one of its posts; markdown renders anchors without
// knowing the thread.

type ThreadContextValue = { readonly threadID: ThreadID; readonly jumpToPost: (no: number) => void };

const ThreadContext = createContext<ThreadContextValue | undefined>(undefined);

/** `jumpToPost` must be stable (useCallback): every anchor of the thread reads it. */
export const ThreadProvider = ({ threadID, jumpToPost, children }: { readonly threadID: ThreadID; readonly jumpToPost: (no: number) => void; readonly children: ReactNode }) => {
  const value = useMemo(() => ({ threadID, jumpToPost }), [threadID, jumpToPost]);
  return <ThreadContext value={value}>{children}</ThreadContext>;
};

export class MissingThreadError extends Error {
  override readonly name = 'MissingThreadError';

  constructor() {
    super('useThreadID needs a ThreadProvider above it');
  }
}

const useThreadContext = (): ThreadContextValue => {
  const value = use(ThreadContext);
  if (value === undefined) throw new MissingThreadError();
  return value;
};

export const useThreadID = (): ThreadID => useThreadContext().threadID;

/** Moves the thread view to post `no` (reading it first when it is not loaded). */
export const useJumpToPost = (): ((no: number) => void) => useThreadContext().jumpToPost;
