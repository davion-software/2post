import { z } from 'zod';

export const liveSchema = z.strictObject({ status: z.literal('ok') });
export const readySchema = liveSchema.extend({
  checks: z.strictObject({ database: z.literal('up') }),
});
export const unavailableSchema = z.strictObject({
  status: z.literal('not_ready'),
  checks: z.strictObject({ database: z.literal('down') }),
});
