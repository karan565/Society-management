import { z } from 'zod';

import { emailSchema, passwordSchema, positiveAmountSchema, uuidParam } from '../../lib/validation.js';

export const createSocietySchema = z.object({
  name: z.string().trim().min(2).max(160),
  address: z.string().trim().max(500).default(''),
  maintenanceAmount: positiveAmountSchema,
  chairmanName: z.string().trim().min(2).max(160),
  chairmanEmail: emailSchema,
  chairmanPassword: passwordSchema
});

export const updateSocietySchema = z
  .object({
    name: z.string().trim().min(2).max(160).optional(),
    address: z.string().trim().max(500).optional(),
    isActive: z.boolean().optional()
  })
  .refine((value) => Object.keys(value).length > 0, 'At least one society field is required.');

export const visibilitySchema = z.object({ visible: z.boolean() });
export const societyIdParams = uuidParam('societyId');
