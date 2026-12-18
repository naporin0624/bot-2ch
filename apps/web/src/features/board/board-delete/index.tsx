import type { BoardSlug } from '@bot-2ch/domain/model';
import { ConfirmDeleteDialog } from '@bot-2ch/ui/confirm-delete-dialog';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useApiClient } from '../../api/api-context';
import { deleteBoard } from '../../api/client';
import { boardQueryKey, viewerQueryOptions } from '../../api/queries';
import { boardActivityQueryOptions } from '../../api/social';
import { canSubmit } from './machine';
import type { BoardDeleteEvent, BoardDeleteInput, BoardDeleteState, DeleteFailure } from './machine';
import { createBoardDelete } from './run';

/** The bound of domain reasonSchema (text(500)); the server checks it again. */
const REASON_MAX = 500;

const failureMessage = (failure: DeleteFailure): string => {
  switch (failure) {
    case 'forbidden':
      return '削除できるのは管理者だけです。';
    case 'invalid':
      return '理由は 1〜500 文字で書いてください。';
    case 'unavailable':
      return '削除できませんでした。少し待ってからもう一度試してください。';
    default: {
      const _exhaustive: never = failure;
      return _exhaustive;
    }
  }
};

type DialogView = { readonly input: BoardDeleteInput; readonly isPending: boolean; readonly error?: string };

const CLOSED: DialogView = { input: { reason: '', typed: '' }, isPending: false };

/** What the dialog shows in each state. */
const viewOf = (state: BoardDeleteState): DialogView => {
  switch (state.kind) {
    case 'idle':
      return CLOSED;
    case 'confirming':
      return { input: state.input, isPending: false };
    case 'submitting':
      return { input: state.input, isPending: true };
    case 'failed':
      return { input: state.input, isPending: false, error: failureMessage(state.failure) };
    case 'done':
      return { ...CLOSED, isPending: true };
    case 'detached':
      return CLOSED;
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

/** Every 勢い ranking (hotQueryOptions keys start with it): `/` shows one. */
const HOT_KEY = ['hot'] as const;

/**
 * Dispatches `detached` once the control is really gone: the cleanup waits a microtask, so StrictMode's
 * unmount / mount (which mounts again before it runs) keeps the dialog.
 */
const useDetachOnUnmount = (dispatch: (event: BoardDeleteEvent) => void): void => {
  const mounts = useRef(0);
  useEffect(() => {
    // USEEFFECT_JUSTIFICATION: the component's lifetime is the external event; the cleanup only dispatches `detached`
    // into the automaton, which decides what a late answer does (the counter only filters StrictMode's remount).
    mounts.current = mounts.current + 1;
    return () => {
      mounts.current = mounts.current - 1;
      queueMicrotask(() => {
        if (mounts.current === 0) dispatch({ kind: 'detached' });
      });
    };
  }, [dispatch]);
};

const isOpenIn = (state: BoardDeleteState): boolean => state.kind !== 'idle';

/** The dialog's automaton, with the request, the caches and the navigation wired in. */
const useBoardDelete = (board: BoardSlug) => {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [driver] = useState(() =>
    createBoardDelete(board, {
      deleteBoard: async (slug, reason) => deleteBoard(client, slug, reason),
      forgetBoard: (slug) => {
        void queryClient.invalidateQueries({ queryKey: boardActivityQueryOptions(client).queryKey, refetchType: 'none' });
        void queryClient.invalidateQueries({ queryKey: HOT_KEY, refetchType: 'none' });
        void queryClient.invalidateQueries({ queryKey: boardQueryKey(slug), refetchType: 'none' });
      },
      navigateHome: () => {
        void navigate({ to: '/' });
      },
    }),
  );
  const state = useSyncExternalStore(driver.subscribe, driver.getState, driver.getState);
  useDetachOnUnmount(driver.dispatch);
  return { state, dispatch: driver.dispatch };
};

const DeleteControl = ({ board, title }: { readonly board: BoardSlug; readonly title: string }) => {
  const { state, dispatch } = useBoardDelete(board);
  const view = viewOf(state);
  const handleOpenChange = useCallback((isOpen: boolean) => dispatch(isOpen ? { kind: 'open' } : { kind: 'cancel' }), [dispatch]);
  const handleReason = useCallback((value: string) => dispatch({ kind: 'reasonChanged', value }), [dispatch]);
  const handleTyped = useCallback((value: string) => dispatch({ kind: 'typedChanged', value }), [dispatch]);
  const handleSubmit = useCallback(() => dispatch({ kind: 'submit' }), [dispatch]);
  return (
    <ConfirmDeleteDialog
      triggerLabel="板を削除"
      title={`板「${title}」を削除`}
      description="板とそのスレッドをすべて削除します。添付も消え、元に戻せません。"
      isOpen={isOpenIn(state)}
      onOpenChange={handleOpenChange}
      reasonLabel="削除の理由"
      reason={view.input.reason}
      onReasonChange={handleReason}
      reasonMaxLength={REASON_MAX}
      confirmText={board}
      confirmLabel={`確認のため、板の ID「${board}」を入力`}
      typed={view.input.typed}
      onTypedChange={handleTyped}
      submitLabel="削除する"
      cancelLabel="やめる"
      isSubmitDisabled={!canSubmit(state)}
      isPending={view.isPending}
      errorMessage={view.error}
      onSubmit={handleSubmit}
    />
  );
};

/** "板を削除" for admins only (GET /api/viewer); everyone else sees nothing, and the server checks again. */
export const BoardDeleteAction = ({ board, title }: { readonly board: BoardSlug; readonly title: string }) => {
  const client = useApiClient();
  const { data } = useQuery(viewerQueryOptions(client));
  // Keyed by the slug: the driver holds its board, so another board gets its own.
  return data?.admin === true ? <DeleteControl key={board} board={board} title={title} /> : null;
};
