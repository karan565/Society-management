import { prisma } from '../db.js';
import { AppError } from '../lib/http.js';

/** Resolves a Super Admin's selected society and ensures it exists and is active. */
export async function requireActiveSociety(societyId) {
  const society = await prisma.society.findUnique({ where: { id: societyId }, select: { id: true, isActive: true } });
  if (!society) throw new AppError(404, 'The selected society does not exist.', 'SOCIETY_NOT_FOUND');
  if (!society.isActive) throw new AppError(409, 'The selected society is inactive.', 'SOCIETY_INACTIVE');
  return society;
}
