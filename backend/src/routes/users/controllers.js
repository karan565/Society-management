import bcrypt from 'bcryptjs';

import { prisma } from '../../db.js';
import { writeAudit } from '../../lib/audit.js';
import { USER_ROLES, userSelect } from '../../lib/constants.js';
import { AppError, parseId } from '../../lib/http.js';
import { BCRYPT_ROUNDS } from '../../lib/security.js';
import { serializeUser } from '../../lib/serializers.js';
import { revokeUserSessions } from '../../services/sessions.js';
import { requireActiveSociety } from '../../services/societyScope.js';

/** Loads a society user the actor is allowed to manage (404 otherwise). */
async function loadManageableUser(req, { allowSelf = true, selfError } = {}) {
  const userId = parseId(req.params.userId, 'user id');
  if (!allowSelf && userId === req.user.id) throw selfError;
  const target = await prisma.user.findUnique({ where: { id: userId }, select: userSelect });
  if (!target || target.societyId !== req.societyId || target.role === USER_ROLES.SUPER_ADMIN) {
    throw new AppError(404, 'The society user could not be found.', 'USER_NOT_FOUND');
  }
  if (req.user.role === USER_ROLES.ADMIN && target.role !== USER_ROLES.RESIDENT) {
    throw new AppError(403, 'Admins can manage resident accounts only.', 'FORBIDDEN');
  }
  return userId;
}

const audit = (tx, req, action, entityId, metadata) =>
  writeAudit(tx, { societyId: req.societyId, actorId: req.user.id, action, entityType: 'User', entityId, metadata });

export async function listUsers(req, res) {
  const selectedSociety = req.get('x-society-id');
  const isSuperAdmin = req.user.role === USER_ROLES.SUPER_ADMIN;

  if (isSuperAdmin && !selectedSociety) {
    const users = await prisma.user.findMany({
      where: { role: { not: USER_ROLES.SUPER_ADMIN } },
      select: { ...userSelect, society: { select: { id: true, name: true } } },
      orderBy: [{ society: { name: 'asc' } }, { name: 'asc' }]
    });
    res.json({ users: users.map(serializeUser) });
    return;
  }

  const societyId = isSuperAdmin ? (await requireActiveSociety(selectedSociety)).id : req.user.societyId;
  const users = await prisma.user.findMany({
    where: { societyId, role: { not: USER_ROLES.SUPER_ADMIN } },
    select: userSelect,
    orderBy: [{ role: 'asc' }, { name: 'asc' }]
  });
  res.json({ users: users.map(serializeUser) });
}

export async function createUser(req, res) {
  const isAdmin = req.body.role === 'admin';
  const societyId =
    req.user.role === USER_ROLES.SUPER_ADMIN ? req.body.societyId || req.get('x-society-id') : req.user.societyId;
  if (!societyId) throw new AppError(400, 'Select a society with the X-Society-Id header.', 'SOCIETY_SCOPE_REQUIRED');
  if (req.user.role === USER_ROLES.ADMIN && req.body.role !== 'resident')
    throw new AppError(403, 'Admins can create resident accounts only.', 'FORBIDDEN');

  const [society, passwordHash] = await Promise.all([
    prisma.society.findFirst({ where: { id: societyId, isActive: true }, select: { id: true } }),
    bcrypt.hash(req.body.password, BCRYPT_ROUNDS)
  ]);
  if (!society) throw new AppError(404, 'The selected society does not exist or is inactive.', 'SOCIETY_NOT_FOUND');

  const user = await prisma.$transaction(async (tx) => {
    const created = await tx.user.create({
      data: {
        societyId,
        name: req.body.name,
        email: req.body.email,
        passwordHash,
        role: isAdmin ? USER_ROLES.ADMIN : USER_ROLES.RESIDENT,
        title: isAdmin ? req.body.title : 'Resident',
        apartment: req.body.apartment,
        phone: req.body.phone
      },
      select: userSelect
    });
    await writeAudit(tx, {
      societyId,
      actorId: req.user.id,
      action: 'user.created',
      entityType: 'User',
      entityId: created.id,
      metadata: { role: created.role }
    });
    return created;
  });
  res.status(201).json({ user: serializeUser(user) });
}

export async function getUser(req, res) {
  const userId = parseId(req.params.userId, 'user id');
  const user = await prisma.user.findFirst({
    where: { id: userId, societyId: req.societyId, role: { not: USER_ROLES.SUPER_ADMIN } },
    select: userSelect
  });
  if (!user || (req.user.role === USER_ROLES.ADMIN && user.role !== USER_ROLES.RESIDENT))
    throw new AppError(404, 'The society user could not be found.', 'USER_NOT_FOUND');
  res.json({ user: serializeUser(user) });
}

export async function updateOwnProfile(req, res) {
  const user = await prisma.user.update({ where: { id: req.user.id }, data: req.body, select: userSelect });
  res.json({ user: serializeUser(user) });
}

export async function updateUser(req, res) {
  const userId = await loadManageableUser(req);
  const user = await prisma.user.update({ where: { id: userId }, data: req.body, select: userSelect });
  res.json({ user: serializeUser(user) });
}

export async function updateUserAccess(req, res) {
  const userId = await loadManageableUser(req, {
    allowSelf: false,
    selfError: new AppError(400, 'You cannot change your own account access.', 'SELF_ACCESS_CHANGE')
  });
  const { isActive } = req.body;
  const user = await prisma.$transaction(async (tx) => {
    const updated = await tx.user.update({ where: { id: userId }, data: { isActive }, select: userSelect });
    if (!isActive) await revokeUserSessions(userId, tx);
    await audit(tx, req, isActive ? 'user.activated' : 'user.deactivated', userId);
    return updated;
  });
  res.json({ user: serializeUser(user) });
}

export async function resetUserPassword(req, res) {
  const userId = await loadManageableUser(req, {
    allowSelf: false,
    selfError: new AppError(400, 'Use the change-password endpoint for your own account.', 'SELF_PASSWORD_RESET')
  });
  const passwordHash = await bcrypt.hash(req.body.password, BCRYPT_ROUNDS);
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { passwordHash, passwordChangedAt: new Date() } });
    await revokeUserSessions(userId, tx);
    await audit(tx, req, 'user.password_reset', userId);
  });
  res.status(204).end();
}

export async function deactivateUser(req, res) {
  const userId = await loadManageableUser(req, {
    allowSelf: false,
    selfError: new AppError(400, 'You cannot deactivate your own account.', 'SELF_DEACTIVATION')
  });
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { isActive: false }, select: { id: true } });
    await revokeUserSessions(userId, tx);
    await audit(tx, req, 'user.deactivated', userId);
  });
  res.status(204).end();
}
