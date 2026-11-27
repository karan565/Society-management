import { USER_ROLES } from '../lib/constants.js';
import { AppError, asyncHandler } from '../lib/http.js';
import { requireActiveSociety } from '../services/societyScope.js';

export const requireRoles = (...roles) => (req, _res, next) => {
  if (!req.user || !roles.includes(req.user.role)) {
    next(new AppError(403, 'You do not have permission to perform this action.', 'FORBIDDEN'));
    return;
  }
  next();
};

export const requireSocietyScope = asyncHandler(async (req, _res, next) => {
  if (req.user.role === USER_ROLES.SUPER_ADMIN) {
    const societyId = req.get('x-society-id') || req.params.societyId || req.body?.societyId || req.query.societyId;
    if (!societyId) throw new AppError(400, 'Select a society with the X-Society-Id header.', 'SOCIETY_SCOPE_REQUIRED');
    req.societyId = (await requireActiveSociety(societyId)).id;
    next();
    return;
  }

  if (!req.user.societyId) throw new AppError(403, 'This account is not assigned to a society.', 'SOCIETY_REQUIRED');
  req.societyId = req.user.societyId;
  next();
});

/** Convenience: roles allowed to manage society data. */
export const requireAdmin = requireRoles(USER_ROLES.ADMIN, USER_ROLES.SUPER_ADMIN);
export const requireResident = requireRoles(USER_ROLES.RESIDENT);
export const requireSuperAdmin = requireRoles(USER_ROLES.SUPER_ADMIN);
