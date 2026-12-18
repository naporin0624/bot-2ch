import type { ErrorComponentProps } from '@tanstack/react-router';
import { useCallback } from 'react';
import { Button, Link } from 'react-aria-components';
import { PageMain } from '../page-main';

// The router's not-found and error screens (root route and createRouter defaults), in the site's own layout instead
// of TanStack's built-in ones.

export const NotFound = () => (
  <PageMain>
    <h1 lang="en">Page not found</h1>
    <p lang="en">
      The board or thread was deleted, or the URL is wrong. <Link href="/">Back to the boards</Link>
    </p>
  </PageMain>
);

export const RouteError = ({ reset }: ErrorComponentProps) => {
  const handleRetry = useCallback(() => reset(), [reset]);
  return (
    <PageMain>
      <h1 lang="en">Could not load this page</h1>
      <p lang="en">Wait a moment and try again.</p>
      <Button onPress={handleRetry} lang="en">
        Try again
      </Button>
    </PageMain>
  );
};
