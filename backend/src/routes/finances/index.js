import { Router } from 'express';

import { requireAuth } from '../../middleware/auth.js';
import { requireAdmin, requireSocietyScope } from '../../middleware/access.js';
import { asyncHandler, validate } from '../../lib/http.js';
import * as controllers from './controllers.js';
import { transactionIdParams, transactionSchema } from './schemas.js';

const router = Router();
const forTransaction = validate(transactionIdParams, 'params');

router.use(requireAuth, requireSocietyScope);

router.get('/balance', asyncHandler(controllers.getBalance));
router.get('/monthly', asyncHandler(controllers.getMonthlySummary));
router.get('/statement', asyncHandler(controllers.getStatement));
router.get('/transactions', asyncHandler(controllers.listTransactions));
router.get('/transactions/:transactionId', forTransaction, asyncHandler(controllers.getTransaction));
router.post('/transactions', requireAdmin, validate(transactionSchema), asyncHandler(controllers.createTransaction));
router.patch(
  '/transactions/:transactionId',
  requireAdmin,
  forTransaction,
  validate(transactionSchema),
  asyncHandler(controllers.updateTransaction)
);
router.delete('/transactions/:transactionId', requireAdmin, forTransaction, asyncHandler(controllers.deleteTransaction));

export default router;
