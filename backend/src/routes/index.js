import { Router } from 'express';

import { authLimiter } from '../middleware/rateLimit.js';
import upiPaymentsRoutes from '../modules/upi-payments/index.js';
import authRoutes from './auth/index.js';
import complaintsRoutes from './complaints/index.js';
import financesRoutes from './finances/index.js';
import maintenanceRoutes from './maintenance/index.js';
import societiesRoutes from './societies/index.js';
import usersRoutes from './users/index.js';

/** All authenticated/public API routes, mounted under /api by app.js. */
const router = Router();

router.use('/auth/login', authLimiter);
router.use('/auth/refresh', authLimiter);
router.use('/auth', authRoutes);
router.use('/societies', societiesRoutes);
router.use('/users', usersRoutes);
router.use('/maintenance', maintenanceRoutes);
router.use('/upi-payments', upiPaymentsRoutes);
router.use('/finances', financesRoutes);
router.use('/complaints', complaintsRoutes);

export default router;
