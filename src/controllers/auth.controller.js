const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const prisma = require('../lib/prisma');
const AppError = require('../utils/AppError');
const { catchAsync } = require('../middlewares/error.middleware');

const registerSchema = z.object({
  email: z.string().trim().toLowerCase().email('Invalid email format').max(254),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(72, 'Password must be at most 72 characters'),
  name: z.string().trim().min(1).max(100),
});

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1).max(72),
});

// Precomputed cost-12 hash used when an email is unknown so login timing stays uniform.
const DUMMY_PASSWORD_HASH = '$2b$12$VLaD4yEEc5QZUhzme00jaewqVOgMyccDLRLxDo/qDf3.NJ7fo7M.K';

const signToken = (userId) =>
  jwt.sign({ userId }, process.env.JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
  });

const register = catchAsync(async (req, res) => {
  const { email, password, name } = registerSchema.parse(req.body);

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) throw new AppError('Email already registered', 409);

  const hashedPassword = await bcrypt.hash(password, 12);

  let user;
  try {
    user = await prisma.user.create({
      data: { email, password: hashedPassword, name, role: 'ATTENDEE' },
      select: { id: true, email: true, name: true, role: true, createdAt: true },
    });
  } catch (err) {
    if (err.code === 'P2002') {
      throw new AppError('Email already registered', 409);
    }
    throw err;
  }

  const token = signToken(user.id);

  res.status(201).json({ status: 'success', data: { token, user } });
});

const login = catchAsync(async (req, res) => {
  const { email, password } = loginSchema.parse(req.body);

  const user = await prisma.user.findUnique({ where: { email } });
  const passwordMatches = await bcrypt.compare(
    password,
    user ? user.password : DUMMY_PASSWORD_HASH
  );

  if (!user || !passwordMatches) {
    throw new AppError('Invalid email or password', 401);
  }

  const token = signToken(user.id);
  const { password: _, ...userWithoutPassword } = user;

  res.json({ status: 'success', data: { token, user: userWithoutPassword } });
});

const getMe = catchAsync(async (req, res) => {
  res.json({ status: 'success', data: { user: req.user } });
});

module.exports = { register, login, getMe };