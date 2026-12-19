import { bindings, defineConfig, exports, triggers } from 'cf/config';

import { environmentForMode, readDeployment } from './src/config/deployment.ts';
import * as entrypoint from './src/server.ts' with { type: 'cf-worker' };

// Generic config: binding names and defaults only. Deployment-specific values (custom domain, D1 id, bucket
// names, admin principals, rate-limit namespaces) come from BOT2CH_* environment variables at build time (src/config/deployment.ts).
// Design spec §14.

// The Worker's identity, shared with the ROOM binding so the stub is typed as RoomDO.
const self = {
  name: 'bot-2ch',
  compatibilityDate: '2026-12-01',
  entrypoint,
  // Replaces the wrangler `migrations` history (v1: new_sqlite_classes RoomDO).
  exports: { RoomDO: exports.durableObject({ storage: 'sqlite' }) },
} as const;

export default defineConfig(({ mode }) => {
  const deployment = readDeployment(process.env);
  return {
    worker: {
      ...self,
      compatibilityFlags: ['nodejs_compat'],
      observability: { enabled: true },
      domains: [...deployment.domains],
      // Hourly sweep of expired uploads and orphaned bodies (design spec §5).
      triggers: [triggers.scheduled({ schedule: '17 * * * *' })],
      env: {
        ENVIRONMENT: bindings.text(environmentForMode(mode)),
        ADMIN_PRINCIPALS: bindings.text<string>(deployment.adminPrincipals),
        MAX_BODY_BYTES: bindings.text<string>('1048576'),
        MAX_IMAGE_BYTES: bindings.text<string>('52428800'),
        MAX_ATTACHMENT_BYTES: bindings.text<string>('52428800'),
        ATTACHMENT_DENYLIST: bindings.text<string>('exe,dll,msi,bat,cmd,com,scr,ps1,sh,jar,apk,dmg,app'),
        ACCESS_TEAM_DOMAIN: bindings.secret(),
        ACCESS_AUD: bindings.secret(),
        TRIP_PEPPER: bindings.secret(),
        // Presigned multipart uploads straight to R2 (S3 API). Without these two and the optional secrets
        // R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY the presigned path answers UPLOADS_UNAVAILABLE. The secrets are not
        // declared: bindings.secret() is always required, and a deploy must not need them (secrets survive deploys).
        R2_ACCOUNT_ID: bindings.text<string>(deployment.r2AccountID),
        FILES_BUCKET_NAME: bindings.text<string>(deployment.filesBucket),
        DB: bindings.d1(deployment.d1),
        FILES: bindings.r2({ name: deployment.filesBucket }),
        BODIES: bindings.r2({ name: deployment.bodiesBucket }),
        ROOM: bindings.durableObject({ worker: self, exportName: 'RoomDO' }),
        // Media Transformations: the frame sheet fetch_attachment shows for a video (issue #6). The binding only runs
        // remotely, so development builds (pnpm dev, the local smoke) leave it out and answer videos with a link alone.
        ...(environmentForMode(mode) === 'production' ? { MEDIA: bindings.media() } : {}),
        // namespace is a user-chosen number scoped to the account, not a resource ID.
        RATE_LIMITER: bindings.rateLimit({ namespace: deployment.rateLimitNamespaces.write, simple: { limit: 30, period: 60 } }),
        // WebSocket upgrade attempts per Access principal across all rooms (reconnects back off, so this is generous).
        WS_RATE_LIMITER: bindings.rateLimit({ namespace: deployment.rateLimitNamespaces.websocket, simple: { limit: 60, period: 60 } }),
        // Searches per Access principal (design spec §6).
        SEARCH_RATE_LIMITER: bindings.rateLimit({ namespace: deployment.rateLimitNamespaces.search, simple: { limit: 30, period: 60 } }),
      },
    },
  };
});
