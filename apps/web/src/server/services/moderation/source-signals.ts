import type { Thread } from '@bot-2ch/domain/model';
import type { RealtimeSignal } from '../types';

/** The post a thread left shows a link to it: once the thread is deleted or moved, open pages read that post again. */
export const sourceSignals = ({ branchedFrom }: Pick<Thread, 'branchedFrom'>): readonly RealtimeSignal[] =>
  branchedFrom === undefined ? [] : [{ kind: 'postRelinked', threadID: branchedFrom.threadID, no: branchedFrom.no }];
