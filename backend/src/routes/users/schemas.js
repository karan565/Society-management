import { z } from 'zod';

import { atLeastOneField, emailSchema, passwordSchema, uuidParam } from '../../lib/validation.js';

export const createUserSchema = z
  .object({
    societyId: z.string().uuid().optional(),
    name: z.string().trim().min(2).max(160),
    email: emailSchema,
    role: z.enum(['admin', 'resident']).default('resident'),
    title: z.string().trim().max(100).default(''),
    apartment: z.string().trim().max(80).default(''),
    phone: z.string().trim().max(40).default(''),
    password: passwordSchema
  })
  .refine((value) => value.role !== 'admin' || Boolean(value.title.trim()), 'Enter the committee position for an admin.')
  .refine((value) => value.role !== 'resident' || Boolean(value.apartment.trim()), 'Enter the apartment or unit for a resident.');

export const updateUserSchema = z
  .object({
    name: z.string().trim().min(2).max(160).optional(),
    title: z.string().trim().max(100).optional(),
    apartment: z.string().trim().max(80).optional(),
    phone: z.string().trim().max(40).optional()
  })
  .refine(...atLeastOneField);

export const ownProfileSchema = z
  .object({
    name: z.string().trim().min(2).max(160).optional(),
    phone: z.string().trim().max(40).optional()
  })
  .refine(...atLeastOneField);

export const accessSchema = z.object({ isActive: z.boolean() });
export const resetPasswordSchema = z.object({ password: passwordSchema });
export const userIdParams = uuidParam('userId');
