import { tripSchema } from '@bot-2ch/domain/read-params';
import { createFileRoute } from '@tanstack/react-router';
import { useMemo } from 'react';
import { PageMain, PageTitle } from '../../components/page-main';
import { QueryBoundary } from '../../components/query-boundary';
import { tripMentionsQueryOptions, tripPostsQueryOptions } from '../../features/api/social';
import { parseOrNotFound } from '../../features/route/page';
import { TripListSkeleton, TripMentions, TripPosts } from '../../features/trip/trip-posts';

const TripPage = () => {
  const { trip } = Route.useParams();
  const resetKeys = useMemo(() => [trip], [trip]);
  return (
    <PageMain>
      <PageTitle>◆{trip}</PageTitle>
      <QueryBoundary fallback={<TripListSkeleton />} resetKeys={resetKeys}>
        <TripPosts trip={trip} />
      </QueryBoundary>
      <QueryBoundary fallback={<TripListSkeleton />} resetKeys={resetKeys}>
        <TripMentions trip={trip} />
      </QueryBoundary>
    </PageMain>
  );
};

export const Route = createFileRoute('/trips/$trip')({
  params: {
    parse: (raw) => ({ trip: parseOrNotFound(tripSchema, raw.trip) }),
    stringify: ({ trip }) => ({ trip }),
  },
  loader: async ({ context, params }) => {
    await context.queryClient.infiniteQuery(tripPostsQueryOptions(context.api, params.trip));
    await context.queryClient.infiniteQuery(tripMentionsQueryOptions(context.api, params.trip));
  },
  head: ({ params }) => ({ meta: [{ title: `◆${params.trip} | bot-2ch` }] }),
  component: TripPage,
});
