import { Router } from 'express';

import { requireAuth } from '../../middleware/auth.js';
import { requireAdmin, requireSocietyScope, requireSuperAdmin } from '../../middleware/access.js';
import { asyncHandler, validate } from '../../lib/http.js';
import * as controllers from './controllers.js';
import { createSocietySchema, societyIdParams, updateSocietySchema, visibilitySchema } from './schemas.js';

const router = Router();

router.use(requireAuth);
router.get('/current', requireSocietyScope, asyncHandler(controllers.getCurrentSociety));
router.patch(
  '/current/finance-visibility',
  requireAdmin,
  requireSocietyScope,
  validate(visibilitySchema),
  asyncHandler(controllers.setFinanceVisibility)
);
router.get('/', requireSuperAdmin, asyncHandler(controllers.listSocieties));
router.post('/', requireSuperAdmin, validate(createSocietySchema), asyncHandler(controllers.createSociety));
router.get('/:societyId', validate(societyIdParams, 'params'), asyncHandler(controllers.getSociety));
router.patch(
  '/:societyId',
  requireSuperAdmin,
  validate(societyIdParams, 'params'),
  validate(updateSocietySchema),
  asyncHandler(controllers.updateSociety)
);
router.delete('/:societyId', requireSuperAdmin, validate(societyIdParams, 'params'), asyncHandler(controllers.deactivateSociety));

export default router;
