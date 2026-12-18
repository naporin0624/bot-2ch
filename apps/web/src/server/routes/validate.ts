import { zValidator } from '@hono/zod-validator';
import type { ValidationTargets } from 'hono';
import type { z } from 'zod';
import { errorBody } from '../http-error';
import { toValidationError } from '@bot-2ch/domain/schemas';

/** zValidator whose failure is the REST error shape: 400 `{ error: 'VALIDATION_FAILED', details }`. */
export const validate = <Target extends keyof ValidationTargets, Schema extends z.ZodType>(target: Target, schema: Schema) =>
  zValidator(target, schema, (result, c) => {
    if (!result.success) return c.json(errorBody(toValidationError(result.error)), 400);
    return undefined;
  });
