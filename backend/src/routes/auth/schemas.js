import { z } from 'zod';

import { emailSchema, passwordSchema, uuidParam } from '../../lib/validation.js';

export const loginSchema = z.object({ email: emailSchema, password: z.string().min(1).max(128) });
export const changePasswordSchema = z.object({ currentPassword: z.string().min(1).max(128), newPassword: passwordSchema });
export const sessionParamsSchema = uuidParam('sessionId');
