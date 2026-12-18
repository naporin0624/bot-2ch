import type { ErrorComponentProps } from '@tanstack/react-router';
import { useCallback } from 'react';
import { Button, Link } from 'react-aria-components';
import { PageMain } from '../page-main';

// The router's not-found and error screens in Japanese (root route and createRouter defaults), instead of
// TanStack's built-in English ones.

export const NotFound = () => (
  <PageMain>
    <h1>ページが見つかりません</h1>
    <p>
      板かスレッドが削除されたか、URL が違います。<Link href="/">板の一覧へ戻る</Link>
    </p>
  </PageMain>
);

export const RouteError = ({ reset }: ErrorComponentProps) => {
  const handleRetry = useCallback(() => reset(), [reset]);
  return (
    <PageMain>
      <h1>読み込めませんでした</h1>
      <p>時間をおいてもう一度お試しください。</p>
      <Button onPress={handleRetry}>もう一度読み込む</Button>
    </PageMain>
  );
};
