import bcrypt from 'bcryptjs';

import { config } from '../../config.js';
import { prisma } from '../../db.js';
import {
  REFRESH_COOKIE,
  clearRefreshCookie,
  hashToken,
  newRefreshToken,
  setRefreshCookie,
  signAccessToken
} from '../../middleware/auth.js';
import { USER_ROLES, userSelect } from '../../lib/constants.js';
import { AppError } from '../../lib/http.js';
import { BCRYPT_ROUNDS, DAY_MS } from '../../lib/security.js';
import { serializeUser } from '../../lib/serializers.js';
import { revokeUserSessions } from '../../services/sessions.js';

// Origin checks for login/refresh/logout run in the `verifyTrustedOrigin` route middleware.

async function createSession(user, req, res) {
  const refreshToken = newRefreshToken();
  const session = await prisma.session.create({
    data: {
      userId: user.id,
      refreshHash: hashToken(refreshToken),
      expiresAt: new Date(Date.now() + config.refreshTokenDays * DAY_MS),
      userAgent: req.get('user-agent')?.slice(0, 500),
      ipAddress: req.ip?.slice(0, 64)
    }
  });
  setRefreshCookie(res, refreshToken);
  return { session, accessToken: signAccessToken(user, session.id) };
}

export async function login(req, res) {
  // One query (user + society status) instead of two.
  const found = await prisma.user.findUnique({
    where: { email: req.body.email },
    include: { society: { select: { isActive: true } } }
  });
  const passwordMatches = found ? await bcrypt.compare(req.body.password, found.passwordHash) : false;
  if (!found || !passwordMatches) throw new AppError(401, 'Email or password is incorrect.', 'INVALID_CREDENTIALS');
  if (!found.isActive) throw new AppError(403, 'This account is inactive. Contact your society administrator.', 'ACCOUNT_INACTIVE');
  const { society, ...user } = found;
  if (user.role !== USER_ROLES.SUPER_ADMIN && !society?.isActive)
    throw new AppError(403, 'This account is not assigned to an active society.', 'SOCIETY_INACTIVE');

  const lastLoginAt = new Date();
  const [{ accessToken, session }] = await Promise.all([
    createSession(user, req, res),
    prisma.user.update({ where: { id: user.id }, data: { lastLoginAt }, select: { id: true } })
  ]);
  res.status(200).json({
    accessToken,
    tokenType: 'Bearer',
    expiresIn: config.jwtAccessTtl,
    session: { id: session.id, expiresAt: session.expiresAt },
    user: serializeUser({ ...user, lastLoginAt })
  });
}

export async function refresh(req, res) {
  const token = req.cookies?.[REFRESH_COOKIE];
  if (!token) throw new AppError(401, 'Your refresh session is missing. Sign in again.', 'REFRESH_REQUIRED');

  const tokenHash = hashToken(token);
  const session = await prisma.session.findFirst({
    where: { refreshHash: tokenHash, revokedAt: null, expiresAt: { gt: new Date() } },
    include: { user: { include: { society: { select: { isActive: true } } } } }
  });
  if (!session || !session.user.isActive || (session.user.role !== USER_ROLES.SUPER_ADMIN && !session.user.societyId)) {
    clearRefreshCookie(res);
    throw new AppError(401, 'Your refresh session has expired or been revoked. Sign in again.', 'INVALID_REFRESH_SESSION');
  }

  const nextRefreshToken = newRefreshToken();
  const rotated = await prisma.session.updateMany({
    where: { id: session.id, refreshHash: tokenHash, revokedAt: null, expiresAt: { gt: new Date() } },
    data: { refreshHash: hashToken(nextRefreshToken), lastUsedAt: new Date() }
  });
  if (rotated.count !== 1) {
    clearRefreshCookie(res);
    throw new AppError(401, 'This refresh token has already been used. Sign in again.', 'REFRESH_TOKEN_REUSED');
  }
  setRefreshCookie(res, nextRefreshToken);

  const user = session.user;
  if (user.role !== USER_ROLES.SUPER_ADMIN && !user.society?.isActive)
    throw new AppError(401, 'The society associated with this session is inactive.', 'SOCIETY_INACTIVE');
  res.json({
    accessToken: signAccessToken(user, session.id),
    tokenType: 'Bearer',
    expiresIn: config.jwtAccessTtl,
    user: serializeUser(user)
  });
}

export async function logout(req, res) {
  const token = req.cookies?.[REFRESH_COOKIE];
  if (token) {
    await prisma.session.updateMany({
      where: { refreshHash: hashToken(token), revokedAt: null },
      data: { revokedAt: new Date() }
    });
  }
  clearRefreshCookie(res);
  res.status(204).end();
}

export async function logoutAll(req, res) {
  await revokeUserSessions(req.user.id);
  clearRefreshCookie(res);
  res.status(204).end();
}

export async function getCurrentUser(req, res) {
  const user = await prisma.user.findUnique({
    where: { id: req.user.id },
    select: { ...userSelect, society: { select: { id: true, name: true, isActive: true } } }
  });
  res.json({ user: serializeUser(user) });
}

export async function listSessions(req, res) {
  const sessions = await prisma.session.findMany({
    where: { userId: req.user.id, revokedAt: null, expiresAt: { gt: new Date() } },
    select: { id: true, createdAt: true, lastUsedAt: true, expiresAt: true, userAgent: true, ipAddress: true },
    orderBy: { lastUsedAt: 'desc' }
  });
  res.json({ sessions, currentSessionId: req.sessionId });
}

export async function revokeSession(req, res) {
  const result = await prisma.session.updateMany({
    where: { id: req.params.sessionId, userId: req.user.id, revokedAt: null },
    data: { revokedAt: new Date() }
  });
  if (!result.count) throw new AppError(404, 'The active session could not be found.', 'SESSION_NOT_FOUND');
  if (req.params.sessionId === req.sessionId) clearRefreshCookie(res);
  res.status(204).end();
}

export async function changePassword(req, res) {
  const user = await prisma.user.findUnique({ where: { id: req.user.id }, select: { id: true, passwordHash: true } });
  if (!(await bcrypt.compare(req.body.currentPassword, user.passwordHash)))
    throw new AppError(400, 'Current password is incorrect.', 'CURRENT_PASSWORD_INCORRECT');
  if (await bcrypt.compare(req.body.newPassword, user.passwordHash))
    throw new AppError(400, 'Choose a password different from your current password.', 'PASSWORD_UNCHANGED');

  const passwordHash = await bcrypt.hash(req.body.newPassword, BCRYPT_ROUNDS);
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: user.id }, data: { passwordHash, passwordChangedAt: new Date() } });
    await revokeUserSessions(user.id, tx);
  });
  clearRefreshCookie(res);
  res.json({ message: 'Password changed. Sign in again with your new password.' });
}
