import { Router } from 'express';
import crypto from 'node:crypto';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';

import { AppError, asyncHandler, validate } from '../../lib/http.js';
import { monthSchema } from '../../lib/validation.js';

const createSessionSchema = z.object({ month: monthSchema }).strict();
const sessionParams = z.object({ sessionId: z.string().uuid() });
const submitSchema = z
  .object({
    transactionId: z.string().trim().max(60).optional(),
    amountPaid: z.coerce.number().finite().positive().optional()
  })
  .strict();

/**
 * Builds the /api/upi-payments router from injected dependencies.
 * When the module is disabled only GET /config is served, so the frontend can detect it.
 */
export function createUpiRouter({ config, service, verifier, authMiddleware, residentOnly, adminOnly }) {
  const router = Router();
  router.use(...authMiddleware);

  router.get('/config', (_req, res) => res.json(service.publicConfig()));
  if (!config.enabled) return router;

  router.post(
    '/sessions',
    residentOnly,
    validate(createSessionSchema),
    asyncHandler(async (req, res) => {
      const session = await service.createSession({
        user: req.user,
        societyId: req.societyId,
        month: req.body.month
      });
      res.status(201).json({ session });
    })
  );

  router.get(
    '/sessions/:sessionId',
    residentOnly,
    validate(sessionParams, 'params'),
    asyncHandler(async (req, res) => {
      res.json({
        session: await service.getSession({
          user: req.user,
          societyId: req.societyId,
          sessionId: req.params.sessionId
        })
      });
    })
  );

  router.post(
    '/sessions/:sessionId/submit',
    residentOnly,
    validate(sessionParams, 'params'),
    validate(submitSchema),
    asyncHandler(async (req, res) => {
      const result = await service.submit({
        user: req.user,
        societyId: req.societyId,
        sessionId: req.params.sessionId,
        body: req.body
      });
      res.status(202).json({ session: result });
    })
  );

  if (config.emailCheckEnabled && verifier) {
    router.post(
      '/check-transactions',
      adminOnly,
      asyncHandler(async (req, res) => {
        res.json(await verifier.checkTransactions({ user: req.user, societyId: req.societyId }));
      })
    );
  }

  return router;
}

export function createInternalUpiRouter({ config, verifier }) {
  const router = Router();
  router.use(
    rateLimit({
      windowMs: 60_000,
      limit: 10,
      standardHeaders: 'draft-8',
      legacyHeaders: false
    })
  );
  router.post(
    '/nightly-reconcile',
    asyncHandler(async (req, res) => {
      const supplied = req.get('x-api-key');
      if (!config.cronApiKeyConfigured || !supplied) {
        throw new AppError(401, 'A valid nightly reconciliation API key is required.', 'CRON_UNAUTHORIZED');
      }
      const suppliedHash = crypto.createHash('sha256').update(supplied).digest();
      if (!crypto.timingSafeEqual(config.cronApiKeyHash, suppliedHash)) {
        throw new AppError(401, 'A valid nightly reconciliation API key is required.', 'CRON_UNAUTHORIZED');
      }
      const dryRunValue = req.query.dryRun;
      if (dryRunValue !== undefined && dryRunValue !== 'true' && dryRunValue !== 'false') {
        throw new AppError(400, 'dryRun must be true or false.', 'INVALID_DRY_RUN');
      }
      res.json(await verifier.nightlyReconcile({ dryRun: dryRunValue === 'true' }));
    })
  );
  return router;
}
