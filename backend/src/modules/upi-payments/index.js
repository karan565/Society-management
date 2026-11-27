/**
 * UPI QR payments module.
 *
 * Plug in : mount the authenticated router under /api/upi-payments and the
 * internal router before the API CORS middleware (see app.js).
 * Plug out: remove those mounts and the startup call; keep the migration only
 * if persisted payment history should remain available.
 */
import { prisma } from '../../db.js';
import { USER_ROLES } from '../../lib/constants.js';
import { requireRoles, requireSocietyScope } from '../../middleware/access.js';
import { requireAuth } from '../../middleware/auth.js';
import { createGmailBankEmailReader } from './bankEmail.js';
import { upiConfig } from './config.js';
import { createInternalUpiRouter, createUpiRouter } from './router.js';
import { createUpiService } from './service.js';
import { createUpiVerifier } from './verifier.js';

const service = createUpiService({ config: upiConfig, prisma });
const bankEmail = createGmailBankEmailReader({ config: upiConfig });
const verifier = createUpiVerifier({ config: upiConfig, prisma, bankEmail });

export async function initializeUpiModule() {
  await service.initialize();
}

export function startUpiWorkers() {
  if (!upiConfig.enabled) return () => {};
  const run = async () => {
    try {
      await Promise.all([service.expireSessions(), verifier.verifyDue()]);
    } catch (error) {
      console.error('UPI background worker iteration failed:', error?.message || error);
    }
  };
  void run();
  const timer = setInterval(() => void run(), 10_000);
  timer.unref();
  return () => clearInterval(timer);
}

export function configureReceiptLinks(createReceiptLink) {
  service.setReceiptLinkFactory(createReceiptLink);
}

export const internalUpiRoutes = createInternalUpiRouter({ config: upiConfig, verifier });

export default createUpiRouter({
  config: upiConfig,
  service,
  verifier,
  authMiddleware: [requireAuth, requireSocietyScope],
  residentOnly: requireRoles(USER_ROLES.RESIDENT),
  adminOnly: requireRoles(USER_ROLES.ADMIN, USER_ROLES.SUPER_ADMIN)
});
