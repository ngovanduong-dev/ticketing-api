const { z } = require('zod');
const prisma = require('../lib/prisma');
const logger = require('../lib/logger');
const AppError = require('../utils/AppError');
const { catchAsync } = require('../middlewares/error.middleware');

const userIdSchema = z.string().uuid('Invalid user id');
const updateRoleSchema = z.object({
  role: z.enum(['ORGANIZER', 'ATTENDEE']),
});

const updateUserRole = catchAsync(async (req, res) => {
  const id = userIdSchema.parse(req.params.id);
  const { role } = updateRoleSchema.parse(req.body);

  const existing = await prisma.user.findUnique({
    where: { id },
    select: { id: true, email: true, name: true, role: true },
  });

  if (!existing) throw new AppError('User not found', 404);
  if (existing.role === 'ADMIN') throw new AppError('Cannot modify admin role', 403);

  const updated = await prisma.user.update({
    where: { id },
    data: { role },
    select: { id: true, email: true, name: true, role: true, updatedAt: true },
  });

  logger.info(
    { targetUserId: updated.id, role: updated.role, updatedBy: req.user.id },
    'User role updated'
  );

  res.json({ status: 'success', data: { user: updated } });
});

module.exports = { updateUserRole };
