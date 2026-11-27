import { Router } from 'express';

import { requireAuth } from '../../middleware/auth.js';
import { requireAdmin, requireSocietyScope } from '../../middleware/access.js';
import { asyncHandler, validate } from '../../lib/http.js';
import * as controllers from './controllers.js';
import {
  accessSchema,
  createUserSchema,
  ownProfileSchema,
  resetPasswordSchema,
  updateUserSchema,
  userIdParams
} from './schemas.js';

const router = Router();
const scoped = [requireAdmin, requireSocietyScope, validate(userIdParams, 'params')];

router.use(requireAuth);
router.get('/', requireAdmin, asyncHandler(controllers.listUsers));
router.post('/', requireAdmin, validate(createUserSchema), asyncHandler(controllers.createUser));
router.get('/:userId', ...scoped, asyncHandler(controllers.getUser));
router.patch('/me', validate(ownProfileSchema), asyncHandler(controllers.updateOwnProfile));
router.patch('/:userId', ...scoped, validate(updateUserSchema), asyncHandler(controllers.updateUser));
router.patch('/:userId/access', ...scoped, validate(accessSchema), asyncHandler(controllers.updateUserAccess));
router.put('/:userId/password', ...scoped, validate(resetPasswordSchema), asyncHandler(controllers.resetUserPassword));
router.delete('/:userId', ...scoped, asyncHandler(controllers.deactivateUser));

export default router;
