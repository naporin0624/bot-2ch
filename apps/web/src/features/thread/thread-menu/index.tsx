import { IconMenu, IconMenuItem, IconMenuSeparator } from '@bot-2ch/ui/icon-menu';
import { GlobeIcon, GlobeOffIcon, LinkIcon, MoveIcon, TopicIcon, TrashIcon } from '@bot-2ch/ui/icons';
import { useCallback, useEffect } from 'react';
import { useModeration } from '../../moderation/thread-moderation';
import { topicWords } from '../../moderation/topic-control/words';
import { RevokeDialog, type ShareControl, isUnread, modeOf, urlOf, useCopyPublicURL } from '../share-control';
import * as styles from './styles.css';

type Gone = {
  /** Runs when the page has no menu: from the start, or once the status read says so. */
  readonly onGone: () => void;
};

/** No menu. Where it may still come (the share status is unread), 共有 and the title stay put when it does. */
const NoMenu = ({ state, onGone }: Pick<ShareControl, 'state'> & Gone) => {
  useEffect(() => {
    // USEEFFECT_JUSTIFICATION: the bar moves the DOM focus, for when the button that had it was replaced by this
    onGone();
  }, [onGone]);
  return isUnread(state) ? <span className={styles.place} /> : null;
};

type AdminActions = Pick<NonNullable<ReturnType<typeof useModeration>>, 'topic' | 'moveThread' | 'deleteThread'>;

type PublishableMenuProps = Gone & { readonly control: ShareControl; readonly admin: AdminActions | undefined };

const AdminItems = ({ topic, moveThread, deleteThread }: AdminActions) => (
  <>
    {topic === undefined ? null : <IconMenuItem label={topicWords.menu[topic.kind]} icon={<TopicIcon />} onAction={topic.open} />}
    <IconMenuItem label="板を移動" icon={<MoveIcon />} onAction={moveThread} />
    <IconMenuItem label="スレを削除" icon={<TrashIcon />} onAction={deleteThread} />
  </>
);

/** The thread's ⋯ menu: 公開URLをコピー and 公開をやめる, or 外部に公開 (which also copies the public URL), and an admin's 議題にする / 議題を終える, 板を移動 and スレを削除. */
const PublishableMenu = ({ control: { state, dispatch }, admin, onGone }: PublishableMenuProps) => {
  const mode = modeOf(state);
  const copy = useCopyPublicURL(urlOf(state));
  // The automaton starts the clipboard write inside this call, which is inside the press.
  const publish = useCallback(() => dispatch({ kind: 'pressed', button: 'publish' }), [dispatch]);
  const revoke = useCallback(() => dispatch({ kind: 'pressed', button: 'revoke' }), [dispatch]);
  if (mode === 'hidden' && admin === undefined) return <NoMenu state={state} onGone={onGone} />;
  return (
    <>
      <IconMenu aria-label="スレの操作" size="lg" isPending={state.kind === 'publishing' || state.kind === 'refreshing'}>
        {mode === 'private' ? <IconMenuItem label="外部に公開" icon={<GlobeIcon />} onAction={publish} /> : null}
        {mode === 'public' ? <IconMenuItem label="公開URLをコピー" icon={<LinkIcon />} onAction={copy} /> : null}
        {mode === 'public' ? <IconMenuItem label="公開をやめる" icon={<GlobeOffIcon />} onAction={revoke} /> : null}
        {mode === 'hidden' || admin === undefined ? null : <IconMenuSeparator />}
        {admin === undefined ? null : <AdminItems {...admin} />}
      </IconMenu>
      <RevokeDialog state={state} dispatch={dispatch} />
    </>
  );
};

/** Nothing where the page cannot publish (the share page), which has no admin controls either. */
export const ThreadMenu = ({ control, onGone }: Gone & { readonly control: ShareControl | undefined }) => {
  const admin = useModeration();
  return control === undefined ? null : <PublishableMenu control={control} admin={admin} onGone={onGone} />;
};
