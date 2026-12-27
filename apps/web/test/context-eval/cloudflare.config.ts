import { bindings, defineConfig } from 'cf/config';

import { LOCAL_D1_ID } from '../../src/config/deployment.ts';
import * as entrypoint from './worker.ts' with { type: 'cf-worker' };

// The Worker of `pnpm context:eval`: the real app on a local D1, never deployed. Size limits are those of cloudflare.config.ts.
export default defineConfig({
  worker: {
    name: 'bot-2ch-context-eval',
    compatibilityDate: '2026-12-01',
    compatibilityFlags: ['nodejs_compat'],
    entrypoint,
    env: {
      MODEL_URL: bindings.text<string>(process.env['CONTEXT_EVAL_MODEL_URL'] ?? ''),
      NOW: bindings.text<string>(process.env['CONTEXT_EVAL_NOW'] ?? ''),
      ENVIRONMENT: bindings.text('development'),
      ADMIN_PRINCIPALS: bindings.text<string>(''),
      MAX_BODY_BYTES: bindings.text<string>('1048576'),
      MAX_IMAGE_BYTES: bindings.text<string>('52428800'),
      MAX_ATTACHMENT_BYTES: bindings.text<string>('52428800'),
      STORAGE_QUOTA_BYTES: bindings.text<string>('53687091200'),
      ATTACHMENT_DENYLIST: bindings.text<string>('exe'),
      TRIP_PEPPER: bindings.text<string>('context-eval-pepper'),
      DB: bindings.d1({ name: 'context-eval', id: LOCAL_D1_ID }),
      FILES: bindings.r2({ name: 'context-eval-files' }),
      BODIES: bindings.r2({ name: 'context-eval-bodies' }),
    },
  },
});
