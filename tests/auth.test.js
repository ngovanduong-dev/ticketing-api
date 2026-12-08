const { randomUUID } = require('node:crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const app = require('../src/app');
const {
  prisma,
  uniqueTestEmail,
  createTestUser,
  createTestCategory,
} = require('./helpers');

describe('auth integration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('registers a new attendee by default', async () => {
    const email = uniqueTestEmail('auth-register');

    const res = await request(app)
      .post('/api/v1/auth/register')
      .send({
        email,
        password: 'password123',
        name: 'Auth Test User',
      });

    expect(res.status).toBe(201);
    expect(res.body.data.token).toEqual(expect.any(String));
    expect(res.body.data.user).toMatchObject({
      email,
      name: 'Auth Test User',
      role: 'ATTENDEE',
    });
    expect(res.body.data.user.password).toBeUndefined();
  });

  it.each(['ORGANIZER', 'ADMIN'])('ignores client-supplied %s role during public registration', async (requestedRole) => {
    const email = uniqueTestEmail(`auth-role-${requestedRole.toLowerCase()}`);
    const category = await createTestCategory();

    const registerRes = await request(app)
      .post('/api/v1/auth/register')
      .send({
        email,
        password: 'password123',
        name: 'Escalation Attempt',
        role: requestedRole,
      });

    expect(registerRes.status).toBe(201);
    expect(registerRes.body.data.user.role).toBe('ATTENDEE');

    const eventRes = await request(app)
      .post('/api/v1/events')
      .set('Authorization', `Bearer ${registerRes.body.data.token}`)
      .send({
        title: 'Unauthorized Event',
        description: 'Should be rejected',
        date: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        venue: 'Test Venue',
        capacity: 10,
        price: 1000,
        categoryId: category.id,
      });

    expect(eventRes.status).toBe(403);
  });

  it('normalizes email on register and login and rejects mixed-case duplicates', async () => {
    const baseEmail = uniqueTestEmail('auth-normalize');
    const mixedCaseEmail = `  ${baseEmail.toUpperCase()}  `;

    const registerRes = await request(app)
      .post('/api/v1/auth/register')
      .send({
        email: mixedCaseEmail,
        password: 'password123',
        name: '  Normalized User  ',
      });

    expect(registerRes.status).toBe(201);
    expect(registerRes.body.data.user.email).toBe(baseEmail);
    expect(registerRes.body.data.user.name).toBe('Normalized User');

    const duplicateRes = await request(app)
      .post('/api/v1/auth/register')
      .send({
        email: baseEmail,
        password: 'password123',
        name: 'Duplicate User',
      });

    expect(duplicateRes.status).toBe(409);

    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({
        email: ` ${baseEmail.toUpperCase()} `,
        password: 'password123',
      });

    expect(loginRes.status).toBe(200);
    expect(loginRes.body.data.user.email).toBe(baseEmail);
  });

  it('rejects passwords longer than 72 characters on register and login', async () => {
    const email = uniqueTestEmail('auth-long-password');
    const longPassword = 'a'.repeat(73);

    const registerRes = await request(app)
      .post('/api/v1/auth/register')
      .send({ email, password: longPassword, name: 'Long Password' });
    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: longPassword });

    expect(registerRes.status).toBe(400);
    expect(loginRes.status).toBe(400);
  });

  it('rejects duplicate email registration', async () => {
    const email = uniqueTestEmail('auth-duplicate');
    const payload = {
      email,
      password: 'password123',
      name: 'Duplicate User',
    };

    await request(app).post('/api/v1/auth/register').send(payload);
    const res = await request(app).post('/api/v1/auth/register').send(payload);

    expect(res.status).toBe(409);
  });

  it('handles concurrent duplicate registrations with 409 instead of 500', async () => {
    const email = uniqueTestEmail('auth-concurrent-dup');
    const payload = {
      email,
      password: 'password123',
      name: 'Concurrent User',
    };

    const responses = await Promise.all([
      request(app).post('/api/v1/auth/register').send(payload),
      request(app).post('/api/v1/auth/register').send(payload),
    ]);

    const statuses = responses.map((r) => r.status).sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);
  });

  it('logs in with valid credentials', async () => {
    const email = uniqueTestEmail('auth-login');
    const password = 'password123';

    await request(app)
      .post('/api/v1/auth/register')
      .send({ email, password, name: 'Login User' });

    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password });

    expect(res.status).toBe(200);
    expect(res.body.data.token).toEqual(expect.any(String));
    expect(res.body.data.user.email).toBe(email);
    expect(res.body.data.user.password).toBeUndefined();
  });

  it('rejects invalid login credentials', async () => {
    const email = uniqueTestEmail('auth-invalid');

    await request(app)
      .post('/api/v1/auth/register')
      .send({
        email,
        password: 'password123',
        name: 'Invalid Login User',
      });

    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: 'wrong-password' });

    expect(res.status).toBe(401);
  });

  it('runs bcrypt compare even when logging in with an unknown email', async () => {
    const compareSpy = vi.spyOn(bcrypt, 'compare');

    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({
        email: uniqueTestEmail('auth-unknown'),
        password: 'wrong-password',
      });

    expect(res.status).toBe(401);
    expect(compareSpy).toHaveBeenCalledTimes(1);
  });

  it('rejects /me without a token or with non-HS256 tokens', async () => {
    const { user } = await createTestUser('ATTENDEE');
    const hs384Token = jwt.sign({ userId: user.id }, process.env.JWT_SECRET, {
      algorithm: 'HS384',
    });
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(JSON.stringify({ userId: user.id })).toString('base64url');
    const unsignedToken = `${header}.${body}.`;

    expect((await request(app).get('/api/v1/auth/me')).status).toBe(401);
    expect(
      (await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${hs384Token}`)).status
    ).toBe(401);
    expect(
      (await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${unsignedToken}`)).status
    ).toBe(401);
  });
});

describe('admin role management', () => {
  it('allows an admin to promote an attendee to organizer and demote back', async () => {
    const { token: adminToken } = await createTestUser('ADMIN');
    const { user: attendee } = await createTestUser('ATTENDEE');

    const promoteRes = await request(app)
      .patch(`/api/v1/users/${attendee.id}/role`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ role: 'ORGANIZER' });

    expect(promoteRes.status).toBe(200);
    expect(promoteRes.body.data.user).toMatchObject({
      id: attendee.id,
      role: 'ORGANIZER',
    });
    expect(promoteRes.body.data.user.password).toBeUndefined();

    const demoteRes = await request(app)
      .patch(`/api/v1/users/${attendee.id}/role`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ role: 'ATTENDEE' });

    expect(demoteRes.status).toBe(200);
    expect(demoteRes.body.data.user.role).toBe('ATTENDEE');
  });

  it.each(['ATTENDEE', 'ORGANIZER'])('rejects role update by %s with 403', async (callerRole) => {
    const { token } = await createTestUser(callerRole);
    const { user: target } = await createTestUser('ATTENDEE');

    const res = await request(app)
      .patch(`/api/v1/users/${target.id}/role`)
      .set('Authorization', `Bearer ${token}`)
      .send({ role: 'ORGANIZER' });

    expect(res.status).toBe(403);
    expect((await prisma.user.findUnique({ where: { id: target.id } })).role).toBe('ATTENDEE');
  });

  it('validates user id, role payload, missing user, and admin protection', async () => {
    const { token: adminToken } = await createTestUser('ADMIN');
    const { user: otherAdmin } = await createTestUser('ADMIN');
    const { user: attendee } = await createTestUser('ATTENDEE');

    const invalidIdRes = await request(app)
      .patch('/api/v1/users/not-a-uuid/role')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ role: 'ORGANIZER' });
    expect(invalidIdRes.status).toBe(400);

    const invalidRoleRes = await request(app)
      .patch(`/api/v1/users/${attendee.id}/role`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ role: 'ADMIN' });
    expect(invalidRoleRes.status).toBe(400);

    const missingRes = await request(app)
      .patch(`/api/v1/users/${randomUUID()}/role`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ role: 'ORGANIZER' });
    expect(missingRes.status).toBe(404);

    const adminTargetRes = await request(app)
      .patch(`/api/v1/users/${otherAdmin.id}/role`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ role: 'ATTENDEE' });
    expect(adminTargetRes.status).toBe(403);
  });
});
