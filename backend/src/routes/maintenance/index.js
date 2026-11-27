import { Router } from 'express';

import { requireAuth } from '../../middleware/auth.js';
import { requireAdmin, requireResident, requireSocietyScope } from '../../middleware/access.js';
import { asyncHandler, validate } from '../../lib/http.js';
import * as controllers from './controllers.js';
import {
  billIdParams,
  generatedBillPaymentSchema,
  paymentInputSchema,
  paymentRequestSchema,
  scheduleSchema
} from './schemas.js';

const router = Router();
const forBill = validate(billIdParams, 'params');

router.use(requireAuth, requireSocietyScope);
router.get('/bills', asyncHandler(controllers.listBills));
router.get('/bills/:billId', forBill, asyncHandler(controllers.getBill));
router.post('/schedule', requireAdmin, validate(scheduleSchema), asyncHandler(controllers.setMaintenanceSchedule));
router.post(
  '/bills/payment-request',
  requireResident,
  validate(paymentRequestSchema),
  asyncHandler(controllers.submitPaymentRequest)
);
router.post('/bills/mark-paid', requireAdmin, validate(generatedBillPaymentSchema), asyncHandler(controllers.markGeneratedBillPaid));
router.post(
  '/bills/:billId/mark-paid',
  requireAdmin,
  forBill,
  validate(paymentInputSchema),
  asyncHandler(controllers.markBillPaid)
);
router.post('/bills/:billId/accept-payment-request', requireAdmin, forBill, asyncHandler(controllers.acceptPaymentRequest));
router.post('/bills/:billId/revert-payment', requireAdmin, forBill, asyncHandler(controllers.revertBillPayment));
router.get('/bills/:billId/payments', forBill, asyncHandler(controllers.listBillPayments));

export default router;
