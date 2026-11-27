import { Router } from 'express';

import { requireAuth } from '../../middleware/auth.js';
import { requireResident, requireSocietyScope } from '../../middleware/access.js';
import { asyncHandler, validate } from '../../lib/http.js';
import * as controllers from './controllers.js';
import { complaintIdParams, createSchema, statusSchema } from './schemas.js';

const router = Router();
const forComplaint = validate(complaintIdParams, 'params');

router.use(requireAuth, requireSocietyScope);

router.get('/', asyncHandler(controllers.listComplaints));
router.get('/:complaintId', forComplaint, asyncHandler(controllers.getComplaint));
router.post('/', requireResident, validate(createSchema), asyncHandler(controllers.createComplaint));
router.patch('/:complaintId/status', forComplaint, validate(statusSchema), asyncHandler(controllers.updateComplaintStatus));
router.delete('/:complaintId', forComplaint, asyncHandler(controllers.deleteComplaint));

export default router;
