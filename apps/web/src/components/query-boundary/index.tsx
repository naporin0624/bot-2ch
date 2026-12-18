import { ErrorFallback } from '@bot-2ch/ui/error-fallback';
import { useQueryErrorResetBoundary } from '@tanstack/react-query';
import { type ReactNode, Suspense } from 'react';
import { ErrorBoundary } from 'react-error-boundary';

export type QueryBoundaryProps = {
  /** A hook-free skeleton the size of the content. */
  readonly fallback: ReactNode;
  /** Values that reset the boundary when they change (route params). */
  readonly resetKeys: readonly unknown[];
  readonly children: ReactNode;
};

/** ErrorBoundary + Suspense for one suspending region; a retry also resets the failed queries. */
export const QueryBoundary = ({ fallback, resetKeys, children }: QueryBoundaryProps) => {
  const { reset } = useQueryErrorResetBoundary();
  return (
    <ErrorBoundary FallbackComponent={ErrorFallback} onReset={reset} resetKeys={resetKeys as unknown[]}>
      <Suspense fallback={fallback}>{children}</Suspense>
    </ErrorBoundary>
  );
};
