// Test Worker for vitest.workers.config.ts: the production classes, without the TanStack Start entry.
export { RoomDO } from '../../src/realtime/room';

export default {
  fetch: async () => new Response('test worker'),
} satisfies ExportedHandler<Env>;
