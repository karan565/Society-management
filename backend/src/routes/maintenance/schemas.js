import { z } from 'zod';

import { monthSchema, paymentInputSchema, positiveAmountSchema, uuidParam } from '../../lib/validation.js';

export const scheduleSchema = z.object({
  month: monthSchema,
  amount: positiveAmountSchema,
  applyPermanently: z.boolean().default(false)
});
export const billIdParams = uuidParam('billId');
export const paymentRequestSchema = paymentInputSchema.extend({ month: monthSchema });
export const generatedBillPaymentSchema = paymentInputSchema.extend({ userId: z.string().uuid(), month: monthSchema });
export { paymentInputSchema };
