import { Router } from 'express';
import pool from '../config/db.js';
import asyncHandler from '../utils/asyncHandler.js';
import ApiError from '../utils/ApiError.js';
import authenticate, { requireOwner } from '../middleware/authenticate.js';
import { createUser, findUserByUsername, toPublicUser } from '../models/user.js';
import { getCurrentPeriod } from '../models/report.js';
import { hashPassword } from '../utils/password.js';
import { isPro } from '../utils/plan.js';
import { optionalString, UUID_RE } from '../utils/validate.js';

const router = Router();

// The owner's team: bookers who sign in with their own username and
// password and work inside the owner's workspace (see the add-teams
// migration). Owner-only throughout.
//
// Adding a member is a Pro feature. If the subscription lapses, existing
// members keep working - on the Free plan's shared daily order limit -
// but no new ones can be added until it is renewed.
router.use(authenticate, requireOwner);

export const MAX_TEAM_MEMBERS = 10;
const MIN_PASSWORD_LENGTH = 8;
const LIMITS = { name: 150, username: 50, phone: 20 };

function requireValidId(id) {
  if (!UUID_RE.test(id)) throw new ApiError(400, 'Invalid team member id.');
}

function readRequired(body, field, errors) {
  const value = body[field];
  if (typeof value !== 'string' || !value.trim()) {
    errors.push(`${field} is required.`);
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length > LIMITS[field]) {
    errors.push(`${field} must be at most ${LIMITS[field]} characters.`);
    return null;
  }
  return trimmed;
}

function readPassword(body, errors, { required }) {
  const { password } = body;
  if (password === undefined && !required) return undefined;
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    errors.push(`password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
    return undefined;
  }
  return password;
}

// Members with this month's figures, so the team screen says who is
// booking what without a second request per person.
async function listMembers(ownerId) {
  const { year, month } = await getCurrentPeriod();
  const { rows } = await pool.query(
    `SELECT u.id, u.name, u.username, u.phone, u.is_active, u.created_at,
            COUNT(o.id)::int AS month_orders,
            COALESCE(SUM(o.total), 0) AS month_sales,
            MAX(o.submitted_at) AS last_order_at
       FROM users u
       LEFT JOIN orders o
         ON o.booker_id = u.id AND o.owner_id = $1 AND o.status = 'submitted'
        AND EXTRACT(YEAR FROM o.submitted_at) = $2 AND EXTRACT(MONTH FROM o.submitted_at) = $3
      WHERE u.workspace_id = $1
      GROUP BY u.id
      ORDER BY u.is_active DESC, u.name ASC`,
    [ownerId, year, month]
  );
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    username: row.username,
    phone: row.phone,
    isActive: row.is_active,
    createdAt: row.created_at,
    monthOrders: row.month_orders,
    monthSales: Number(row.month_sales),
    lastOrderAt: row.last_order_at,
  }));
}

// GET /api/team - { members, limit, canAdd }
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const members = await listMembers(req.ownerId);
    const active = members.filter((member) => member.isActive).length;
    res.json({
      members,
      limit: MAX_TEAM_MEMBERS,
      canAdd: isPro(req.user) && active < MAX_TEAM_MEMBERS,
    });
  })
);

// POST /api/team - Body: { name, username, password, phone? }
// Creates a booker account in the owner's workspace. Pro only (402).
router.post(
  '/',
  asyncHandler(async (req, res) => {
    if (!isPro(req.user)) {
      throw new ApiError(402, 'Adding team members is a Pro feature.', { code: 'PRO_REQUIRED' });
    }

    const body = req.body ?? {};
    const errors = [];
    const name = readRequired(body, 'name', errors);
    const username = readRequired(body, 'username', errors);
    const password = readPassword(body, errors, { required: true });
    const phone = optionalString(body.phone, 'phone', LIMITS.phone, errors);
    if (errors.length > 0) throw new ApiError(400, errors[0], errors);

    const { rows } = await pool.query(
      'SELECT COUNT(*)::int AS n FROM users WHERE workspace_id = $1 AND is_active',
      [req.ownerId]
    );
    if (rows[0].n >= MAX_TEAM_MEMBERS) {
      throw new ApiError(400, `A team can have at most ${MAX_TEAM_MEMBERS} active members. Deactivate one first.`);
    }

    if (await findUserByUsername(username)) {
      throw new ApiError(409, 'That username is already taken.');
    }

    let member;
    try {
      member = await createUser({
        name,
        username,
        passwordHash: await hashPassword(password),
        phone,
        workspaceId: req.ownerId,
      });
    } catch (err) {
      if (err.code === '23505') throw new ApiError(409, 'That username is already taken.');
      throw err;
    }

    res.status(201).json({ member: toPublicUser(member) });
  })
);

// PUT /api/team/:id - Body: any of { name, phone, password, isActive }
// Rename, reset a forgotten password, or deactivate (they are signed out
// at once - authenticate re-checks on every request) / reactivate. Members
// are never deleted: their orders and payments name them.
router.put(
  '/:id',
  asyncHandler(async (req, res) => {
    requireValidId(req.params.id);
    const body = req.body ?? {};
    const errors = [];
    const sets = [];
    const params = [];

    if (body.name !== undefined) {
      const name = readRequired(body, 'name', errors);
      if (name) {
        params.push(name);
        sets.push(`name = $${params.length}`);
      }
    }
    if (body.phone !== undefined) {
      params.push(optionalString(body.phone, 'phone', LIMITS.phone, errors));
      sets.push(`phone = $${params.length}`);
    }
    const password = readPassword(body, errors, { required: false });
    if (password) {
      params.push(await hashPassword(password));
      sets.push(`password_hash = $${params.length}`);
    }
    if (body.isActive !== undefined) {
      if (typeof body.isActive !== 'boolean') {
        errors.push('isActive must be a boolean.');
      } else {
        if (body.isActive) {
          const { rows } = await pool.query(
            'SELECT COUNT(*)::int AS n FROM users WHERE workspace_id = $1 AND is_active AND id <> $2',
            [req.ownerId, req.params.id]
          );
          if (rows[0].n >= MAX_TEAM_MEMBERS) {
            errors.push(`A team can have at most ${MAX_TEAM_MEMBERS} active members.`);
          }
        }
        params.push(body.isActive);
        sets.push(`is_active = $${params.length}`);
      }
    }
    if (errors.length > 0) throw new ApiError(400, errors[0], errors);
    if (sets.length === 0) throw new ApiError(400, 'At least one field must be provided.');

    params.push(req.params.id, req.ownerId);
    const { rowCount } = await pool.query(
      `UPDATE users SET ${sets.join(', ')} WHERE id = $${params.length - 1} AND workspace_id = $${params.length}`,
      params
    );
    if (!rowCount) throw new ApiError(404, 'Team member not found.');

    const members = await listMembers(req.ownerId);
    res.json({ member: members.find((member) => member.id === req.params.id) });
  })
);

export default router;
