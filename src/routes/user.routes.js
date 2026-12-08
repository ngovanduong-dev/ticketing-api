const router = require('express').Router();
const { updateUserRole } = require('../controllers/user.controller');
const authenticate = require('../middlewares/auth.middleware');
const requireRole = require('../middlewares/role.middleware');

router.patch('/:id/role', authenticate, requireRole('ADMIN'), updateUserRole);

module.exports = router;
