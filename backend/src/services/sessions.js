import { prisma } from '../db.js';

/** Revokes every active refresh session of a user (optionally inside a transaction). */
export function revokeUserSessions(userId, tx = prisma) {
  return tx.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
}

/** Revokes every active session of every user in a society. */
export function revokeSocietySessions(societyId, tx = prisma) {
  return tx.session.updateMany({
    where: { user: { is: { societyId } }, revokedAt: null },
    data: { revokedAt: new Date() }
  });
}
