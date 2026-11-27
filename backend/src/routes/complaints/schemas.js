import { z } from 'zod';

import { uuidParam } from '../../lib/validation.js';

export const createSchema = z.object({
  type: z.enum(['Complaint', 'Suggestion']),
  title: z.string().trim().min(1).max(100),
  description: z.string().trim().min(1).max(2000)
});
export const statusSchema = z.object({ status: z.enum(['in progress', 'rejected', 'closed', 'completed']) });
export const complaintIdParams = uuidParam('complaintId');
