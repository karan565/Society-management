import { z } from 'zod';

import { dateSchema, positiveAmountSchema, uuidParam } from '../../lib/validation.js';

export const transactionSchema = z.object({
  type: z.enum(['income', 'expense']),
  title: z.string().trim().min(1).max(160),
  amount: positiveAmountSchema,
  date: dateSchema,
  notes: z.string().trim().max(2000).default('')
});
export const transactionIdParams = uuidParam('transactionId');
