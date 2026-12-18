import type { Attachment, PostBody as PostBodyValue } from '@bot-2ch/domain/model';
import { type RefObject, useCallback, useRef, useState, useSyncExternalStore } from 'react';
import { Button } from 'react-aria-components';
import type { PostChunk } from '../../../server/services/types';
import { type Driver, createDriver } from '../../automaton/driver';
import { PostMarkdown, type ReplyAnchorComponent } from '../post-markdown';
import { type ReadMoreEffect, type ReadMoreEvent, type ReadMoreState, fx, initialReadMore, previewOf, transition, visibleText } from '../read-more';
import * as styles from './styles.css';

export type FetchChunk = (offset: number, length: number) => Promise<PostChunk>;

export type PostBodyProps = {
  readonly body: PostBodyValue;
  readonly attachments: readonly Attachment[];
  readonly anchor: ReplyAnchorComponent;
  /** read_post chunks (GET /api/threads/:id/posts/:no/chunk). */
  readonly fetchChunk: FetchChunk;
  readonly highlightChars?: number;
};

const ISSUED: ReadMoreEvent = { kind: 'issued' };

/** Runs one fetchChunk effect and reports the outcome; it handles its own failure. */
const pullChunk = async (fetchChunk: FetchChunk, effect: Extract<ReadMoreEffect, { kind: 'fetchChunk' }>, dispatch: (event: ReadMoreEvent) => void): Promise<void> => {
  try {
    const chunk = await fetchChunk(effect.offset, effect.length);
    dispatch({ kind: 'chunkLoaded', offset: effect.offset, text: chunk.text, nextOffset: chunk.nextOffset });
  } catch (error) {
    console.warn('[read-more]', error);
    dispatch({ kind: 'chunkFailed', offset: effect.offset });
  }
};

const createReadMore = (body: PostBodyValue, fetchChunk: FetchChunk, root: RefObject<HTMLDivElement | null>): Driver<ReadMoreState, ReadMoreEvent> =>
  createDriver<ReadMoreState, ReadMoreEvent, ReadMoreEffect>(initialReadMore(body), {
    transition,
    fx,
    issued: ISSUED,
    run: (effect, dispatch) => {
      switch (effect.kind) {
        case 'fetchChunk':
          // The driver is synchronous; the pull reports back through dispatch.
          void pullChunk(fetchChunk, effect, dispatch);
          return;
        case 'focusBody':
          // The pressed button is about to go: the reader goes on from the body (no scroll; it is where they are).
          root.current?.focus({ preventScroll: true });
          return;
        default: {
          const _exhaustive: never = effect;
          return _exhaustive;
        }
      }
    },
  });

/** The "Read more" control; it exists only while there is more to read. */
const ReadMoreButton = ({ state, onPress }: { readonly state: ReadMoreState; readonly onPress: () => void }) => {
  switch (state.kind) {
    case 'complete':
      return null;
    case 'collapsed':
    case 'partial':
      return (
        <Button className={styles.more} onPress={onPress} lang="en">
          Read more
        </Button>
      );
    case 'loading':
      return (
        <Button className={styles.more} isPending lang="en">
          Loading…
        </Button>
      );
    case 'failed':
      return (
        <Button className={styles.more} data-failed="" onPress={onPress} lang="en">
          Could not load. Try again
        </Button>
      );
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

/** A post body within the render cap, with "Read more" for the rest (design spec §7). */
export const PostBody = ({ body, attachments, anchor, fetchChunk, highlightChars }: PostBodyProps) => {
  const root = useRef<HTMLDivElement>(null);
  const [driver] = useState(() => createReadMore(body, fetchChunk, root));
  const state = useSyncExternalStore(driver.subscribe, driver.getState, driver.getState);
  const handleExpand = useCallback(() => driver.dispatch({ kind: 'expand' }), [driver]);
  return (
    <div className={styles.root} ref={root} tabIndex={-1}>
      <PostMarkdown markdown={visibleText(state, previewOf(body))} attachments={attachments} anchor={anchor} highlightChars={highlightChars} />
      <ReadMoreButton state={state} onPress={handleExpand} />
    </div>
  );
};
