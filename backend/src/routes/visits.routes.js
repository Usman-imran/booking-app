import { Router } from 'express';
import pool from '../config/db.js';
import asyncHandler from '../utils/asyncHandler.js';
import ApiError from '../utils/ApiError.js';
import authenticate, { requireOwner } from '../middleware/authenticate.js';
import {
  addVisits,
  copyRoute,
  deleteVisit,
  findVisit,
  listVisits,
  reorderVisits,
  setVisitStatus,
  summarizeRoutes,
  toPublicVisit,
  VISIT_STATUSES,
} from '../models/visit.js';
import { notifyRoutePlanned } from '../utils/notify.js';
import { isValidDateString, optionalString, UUID_RE } from '../utils/validate.js';

const router = Router();

// Route planning (models/visit.js). Every booker plans and walks their own
// route; the owner can also plan a team member's, by passing `bookerId`.
router.use(authenticate);

function requireDate(value, field = 'date') {
  if (!isValidDateString(value)) {
    throw new ApiError(400, `${field} must be a valid date in YYYY-MM-DD format.`);
  }
  return value;
}

// Whose route a request is about. A team member: always their own. The
// owner: their own, or a member of their team named by `bookerId`.
async function resolveBooker(req, raw) {
  if (raw === undefined || raw === null || raw === '' || raw === req.user.id) return req.user.id;
  if (!req.isOwner) {
    throw new ApiError(403, "You can only plan your own route.", { code: 'OWNER_ONLY' });
  }
  if (typeof raw !== 'string' || !UUID_RE.test(raw)) {
    throw new ApiError(400, 'bookerId must be a valid id.');
  }
  const { rows } = await pool.query('SELECT id FROM users WHERE id = $1 AND workspace_id = $2', [raw, req.ownerId]);
  if (!rows[0]) throw new ApiError(400, 'That booker is not on your team.');
  return raw;
}

// A visit the caller may change: in the workspace, and their own unless
// they are the owner.
async function loadVisit(req) {
  if (!UUID_RE.test(req.params.id)) throw new ApiError(400, 'Invalid visit id.');
  const visit = await findVisit(req.ownerId, req.params.id);
  if (!visit || (!req.isOwner && visit.booker_id !== req.user.id)) {
    throw new ApiError(404, 'Visit not found.');
  }
  return visit;
}

function summarize(visits) {
  return {
    planned: visits.length,
    visited: visits.filter((visit) => visit.status === 'visited').length,
    skipped: visits.filter((visit) => visit.status === 'skipped').length,
    orders: visits.filter((visit) => visit.order_id).length,
  };
}

async function respondWithRoute(res, { ownerId, bookerId, date }, extra = {}) {
  const visits = await listVisits({ ownerId, bookerId, date });
  res.json({ date, bookerId, summary: summarize(visits), visits: visits.map(toPublicVisit), ...extra });
}

// GET /api/visits?date=YYYY-MM-DD&bookerId= - one booker's route for a day.
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const date = requireDate(req.query.date);
    const bookerId = await resolveBooker(req, req.query.bookerId);
    await respondWithRoute(res, { ownerId: req.ownerId, bookerId, date });
  })
);

// GET /api/visits/team?date= - every booker's progress on that day (owner).
router.get(
  '/team',
  requireOwner,
  asyncHandler(async (req, res) => {
    const date = requireDate(req.query.date);
    res.json({ date, bookers: await summarizeRoutes({ ownerId: req.ownerId, date }) });
  })
);

// POST /api/visits - Body: { date, customerIds: [...], bookerId? }
// Appends shops to the route; ones already on it are skipped.
router.post(
  '/',
  asyncHandler(async (req, res) => {
    const body = req.body ?? {};
    const date = requireDate(body.date);
    const bookerId = await resolveBooker(req, body.bookerId);
    const ids = body.customerIds;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 150 || ids.some((id) => typeof id !== 'string' || !UUID_RE.test(id))) {
      throw new ApiError(400, 'customerIds must be a list of 1 to 150 valid customer ids.');
    }

    const added = await addVisits({ ownerId: req.ownerId, bookerId, date, customerIds: ids, createdBy: req.user.id });
    if (added > 0 && bookerId !== req.user.id) {
      notifyRoutePlanned({ bookerId, plannerName: req.user.name, date, count: added }).catch((err) =>
        console.error('Could not send the route notification', err.message)
      );
    }
    res.status(201);
    await respondWithRoute(res, { ownerId: req.ownerId, bookerId, date }, { added });
  })
);

// POST /api/visits/copy - Body: { fromDate, toDate, bookerId? }
// Repeats a past day's route (e.g. last week's same day) as a fresh plan.
router.post(
  '/copy',
  asyncHandler(async (req, res) => {
    const body = req.body ?? {};
    const fromDate = requireDate(body.fromDate, 'fromDate');
    const toDate = requireDate(body.toDate, 'toDate');
    if (fromDate === toDate) throw new ApiError(400, 'Choose a different day to copy from.');
    const bookerId = await resolveBooker(req, body.bookerId);

    const added = await copyRoute({ ownerId: req.ownerId, bookerId, fromDate, toDate, createdBy: req.user.id });
    if (added > 0 && bookerId !== req.user.id) {
      notifyRoutePlanned({ bookerId, plannerName: req.user.name, date: toDate, count: added }).catch(() => {});
    }
    await respondWithRoute(res, { ownerId: req.ownerId, bookerId, date: toDate }, { added });
  })
);

// PUT /api/visits/order - Body: { date, ids: [every visit id, in order], bookerId? }
router.put(
  '/order',
  asyncHandler(async (req, res) => {
    const body = req.body ?? {};
    const date = requireDate(body.date);
    const bookerId = await resolveBooker(req, body.bookerId);
    if (!Array.isArray(body.ids) || body.ids.some((id) => typeof id !== 'string' || !UUID_RE.test(id))) {
      throw new ApiError(400, 'ids must be a list of visit ids.');
    }
    await reorderVisits({ ownerId: req.ownerId, bookerId, date, ids: body.ids });
    await respondWithRoute(res, { ownerId: req.ownerId, bookerId, date });
  })
);

// PUT /api/visits/:id - Body: { status, note? }
// Visited / skipped (with a reason) / back to planned. A visit an order was
// booked on stays visited.
router.put(
  '/:id',
  asyncHandler(async (req, res) => {
    const visit = await loadVisit(req);
    const body = req.body ?? {};
    if (!VISIT_STATUSES.includes(body.status)) {
      throw new ApiError(400, `status must be one of: ${VISIT_STATUSES.join(', ')}.`);
    }
    const errors = [];
    const note = body.note === undefined ? undefined : optionalString(body.note, 'note', 300, errors);
    if (errors.length > 0) throw new ApiError(400, errors[0], errors);
    if (visit.order_id && body.status !== 'visited') {
      throw new ApiError(409, 'An order was booked on this visit, so it stays visited.');
    }

    const updated = await setVisitStatus({ ownerId: req.ownerId, id: visit.id, status: body.status, note });
    res.json({ visit: toPublicVisit(updated) });
  })
);

// DELETE /api/visits/:id - takes the shop off the route.
router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const visit = await loadVisit(req);
    await deleteVisit(req.ownerId, visit.id);
    res.json({ deleted: true });
  })
);

export default router;
