import { Hono } from 'hono';
import type { HonoEnv } from '../services/types';

/** Who the page is shown to, as far as the UI needs: only whether the admin controls appear (never trusted for writes). */
export const viewerRoutes = new Hono<HonoEnv>().get('/', (c) => {
  c.header('Cache-Control', 'private, no-store');
  const { principal } = c.var;
  return c.json({ admin: principal != null && c.var.services.moderation.isAdmin(principal) }, 200);
});
