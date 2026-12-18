import type { ThreadID } from '@bot-2ch/domain/model';
import { type ReactNode, createContext, use } from 'react';

// The thread a `>>N` anchor points into; markdown renders anchors without knowing the thread.

const ThreadContext = createContext<ThreadID | undefined>(undefined);

export const ThreadProvider = ({ threadID, children }: { readonly threadID: ThreadID; readonly children: ReactNode }) => <ThreadContext value={threadID}>{children}</ThreadContext>;

export class MissingThreadError extends Error {
  override readonly name = 'MissingThreadError';

  constructor() {
    super('useThreadID needs a ThreadProvider above it');
  }
}

export const useThreadID = (): ThreadID => {
  const threadID = use(ThreadContext);
  if (threadID === undefined) throw new MissingThreadError();
  return threadID;
};
