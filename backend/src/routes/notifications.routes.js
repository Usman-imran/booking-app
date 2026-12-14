import { Router } from 'express';
import pool from '../config/db.js';
import asyncHandler from '../utils/asyncHandler.js';
import ApiError from '../utils/ApiError.js';
import authenticate from '../middleware/authenticate.js';
import { pagination, readPaging, UUID_RE } from '../utils/validate.js';

const router = Router();

// The signed-in user's notification feed and the devices push goes to
// (utils/notify.js writes both).
router.use(authenticate);

// An Expo push token: ExponentPushToken[...] (or the older ExpoPushToken[...]).
const EXPO_TOKEN_RE = /^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,200}\]$/;

function toPublicNotification(row) {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    body: row.body,
    data: row.data,
    read: Boolean(row.read_at),
    createdAt: row.created_at,
  };
}

// GET /api/notifications?page=&limit= - newest first, with the unread count.
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { page, limit } = readPaging(req.query, { defaultLimit: 30 });
    const [{ rows }, counts] = await Promise.all([
      pool.query(
        `SELECT id, type, title, body, data, read_at, created_at FROM notifications
          WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
        [req.user.id, limit, (page - 1) * limit]
      ),
      pool.query(
        `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE read_at IS NULL)::int AS unread
           FROM notifications WHERE user_id = $1`,
        [req.user.id]
      ),
    ]);
    res.json({
      notifications: rows.map(toPublicNotification),
      unread: counts.rows[0].unread,
      pagination: pagination(page, limit, counts.rows[0].total),
    });
  })
);

// GET /api/notifications/unread-count - for the bell badge, cheaply.
router.get(
  '/unread-count',
  asyncHandler(async (req, res) => {
    const { rows } = await pool.query(
      'SELECT COUNT(*)::int AS unread FROM notifications WHERE user_id = $1 AND read_at IS NULL',
      [req.user.id]
    );
    res.json({ unread: rows[0].unread });
  })
);

// POST /api/notifications/read - Body: { ids: [...] } or { all: true }
router.post(
  '/read',
  asyncHandler(async (req, res) => {
    const body = req.body ?? {};
    if (body.all === true) {
      await pool.query('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL', [req.user.id]);
    } else if (Array.isArray(body.ids) && body.ids.length <= 200 && body.ids.every((id) => typeof id === 'string' && UUID_RE.test(id))) {
      await pool.query(
        'UPDATE notifications SET read_at = now() WHERE user_id = $1 AND id = ANY($2::uuid[]) AND read_at IS NULL',
        [req.user.id, body.ids]
      );
    } else {
      throw new ApiError(400, 'Send { all: true } or { ids: [...] } with up to 200 ids.');
    }
    res.json({ ok: true });
  })
);

// POST /api/notifications/devices - Body: { token, platform? }
// Registers this device for push. A token moves to whoever signed in on
// the device last, so a shared phone never pushes to the previous user.
router.post(
  '/devices',
  asyncHandler(async (req, res) => {
    const { token, platform } = req.body ?? {};
    if (typeof token !== 'string' || !EXPO_TOKEN_RE.test(token)) {
      throw new ApiError(400, 'token must be an Expo push token.');
    }
    const safePlatform = typeof platform === 'string' ? platform.slice(0, 20) : null;
    await pool.query(
      `INSERT INTO push_tokens (token, user_id, platform) VALUES ($1, $2, $3)
       ON CONFLICT (token) DO UPDATE SET user_id = EXCLUDED.user_id, platform = EXCLUDED.platform, last_seen_at = now()`,
      [token, req.user.id, safePlatform]
    );
    res.status(201).json({ ok: true });
  })
);

// POST /api/notifications/devices/remove - Body: { token }. Called on sign-out.
router.post(
  '/devices/remove',
  asyncHandler(async (req, res) => {
    const { token } = req.body ?? {};
    if (typeof token !== 'string' || !EXPO_TOKEN_RE.test(token)) {
      throw new ApiError(400, 'token must be an Expo push token.');
    }
    await pool.query('DELETE FROM push_tokens WHERE token = $1 AND user_id = $2', [token, req.user.id]);
    res.json({ ok: true });
  })
);

export default router;
