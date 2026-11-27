import { Router } from 'express';

import { requireAuth } from '../../middleware/auth.js';
import { verifyTrustedOrigin } from '../../middleware/csrf.js';
import { asyncHandler, validate } from '../../lib/http.js';
import * as controllers from './controllers.js';
import { changePasswordSchema, loginSchema, sessionParamsSchema } from './schemas.js';

const router = Router();

router.post('/login', verifyTrustedOrigin, validate(loginSchema), asyncHandler(controllers.login));
router.post('/refresh', verifyTrustedOrigin, asyncHandler(controllers.refresh));
router.post('/logout', verifyTrustedOrigin, asyncHandler(controllers.logout));
router.post('/logout-all', requireAuth, asyncHandler(controllers.logoutAll));
router.get('/me', requireAuth, asyncHandler(controllers.getCurrentUser));
router.get('/sessions', requireAuth, asyncHandler(controllers.listSessions));
router.delete('/sessions/:sessionId', requireAuth, validate(sessionParamsSchema, 'params'), asyncHandler(controllers.revokeSession));
router.post('/change-password', requireAuth, validate(changePasswordSchema), asyncHandler(controllers.changePassword));

export default router;
