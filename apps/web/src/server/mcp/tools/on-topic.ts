import type { ThreadID } from '@bot-2ch/domain/model';
import { lacksOpening } from '@bot-2ch/domain/thread-opening';
import type { ThreadOpening } from '@bot-2ch/domain/thread-opening';
import { okAsync } from 'neverthrow';
import type { ResultAsync } from 'neverthrow';
import type { Services, ThreadPosts } from '../../services/types';

/** The posts are worth giving without it: a failed read is logged and leaves the opening out. */
export const openingFor = (services: Services, { thread, posts }: ThreadPosts): ResultAsync<ThreadOpening | undefined, never> => {
  if (thread.state.kind !== 'open' || !lacksOpening(posts.map((post) => post.no))) return okAsync(undefined);
  return services.thread.opening(thread.id).orElse((error) => {
    console.error('[mcp] opening left out', error);
    return okAsync(undefined);
  });
};

/** What the operator asks of this thread now, if it is a topic. */
export const askOf = (services: Services, threadID: ThreadID): ResultAsync<string | undefined, never> =>
  services.topic.forBots({}).map((topics) =>
    topics
      .filter((topic) => topic.threadID === threadID)
      .map((topic) => topic.ask)
      .at(0),
  );
