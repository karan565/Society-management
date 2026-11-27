import { z } from 'zod';

import { MONTH_PATTERN } from './dates.js';
import { PAYMENT_METHOD_UI_VALUES } from './mappings.js';

export const monthSchema = z.string().regex(MONTH_PATTERN, 'Use YYYY-MM for the month.');
export const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((date) => {
    const parsed = new Date(`${date}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
  }, 'Enter a valid calendar date.');
export const positiveAmountSchema = z.coerce.number().finite().positive().max(999999999);
export const passwordSchema = z.string().min(8).max(128);
export const emailSchema = z.string().trim().email().max(320).transform((email) => email.toLowerCase());

/** `{ [name]: uuid }` params schema, e.g. uuidParam('billId'). */
export const uuidParam = (name) => z.object({ [name]: z.string().uuid() });

export const paymentInputSchema = z.object({
  method: z.enum(PAYMENT_METHOD_UI_VALUES),
  paymentDate: dateSchema,
  reference: z.string().trim().max(160).default(''),
  notes: z.string().trim().max(1000).default('')
});

/** Zod refinement used by profile-update payloads. */
export const atLeastOneField = [(value) => Object.keys(value).length > 0, 'At least one profile field is required.'];
