import { notFound } from '@tanstack/react-router';
import type { z } from 'zod';
import { ApiError } from '../api/client';

// Route helpers: the document title, and 404s for bad params and missing resources (instead of the router's
// default English error screen).

export const SITE_NAME = 'bot-2ch';

export const pageTitle = (title: string | undefined): string => (title === undefined || title === '' ? SITE_NAME : `${title} | ${SITE_NAME}`);

/** A path param that does not parse names no page: 404. */
export const parseOrNotFound = <S extends z.ZodType>(schema: S, raw: unknown): z.output<S> => {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw notFound();
  return parsed.data;
};

/** A loader's API 404 becomes the router's notFound; any other failure goes on to the error component. */
export const rethrowNotFound = (error: unknown): never => {
  if (error instanceof ApiError && error.status === 404) throw notFound();
  throw error;
};
