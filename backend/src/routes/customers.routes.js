import { Router } from 'express';
import asyncHandler from '../utils/asyncHandler.js';
import ApiError from '../utils/ApiError.js';
import authenticate from '../middleware/authenticate.js';
import {
  createCustomer,
  deactivateCustomer,
  findCustomerByCode,
  findCustomerById,
  listCustomerAreas,
  listCustomers,
  toPublicCustomer,
  updateCustomer,
} from '../models/customer.js';
import { getCustomerBalance, getCustomerStatement } from '../models/ledger.js';

const router = Router();

// Every customer endpoint requires a logged-in user, and every query below
// is scoped to the caller's workspace (req.ownerId): an owner and their
// team share one customer list.
router.use(authenticate);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const FIELD_LIMITS = {
  name: 150,
  code: 50,
  contactPerson: 150,
  phone: 20,
  alternatePhone: 20,
  cityArea: 100,
  customerType: 50,
};

function requireValidId(id) {
  if (!UUID_RE.test(id)) {
    throw new ApiError(400, 'Invalid customer id.');
  }
}

// Validates and normalizes a create/update payload. In partial mode
// (updates), a field missing from the body is simply left untouched;
// a field that IS present is still validated the same way either way.
function validateCustomerPayload(body, { partial }) {
  const errors = [];
  const data = {};

  function readString(field, { required = false } = {}) {
    const value = body[field];

    if (value === undefined) {
      if (required && !partial) errors.push(`${field} is required.`);
      return;
    }

    if (value !== null && typeof value !== 'string') {
      errors.push(`${field} must be a string.`);
      return;
    }

    const trimmed = value === null ? '' : value.trim();

    if (required && !trimmed) {
      errors.push(`${field} is required.`);
      return;
    }

    const limit = FIELD_LIMITS[field];
    if (limit && trimmed.length > limit) {
      errors.push(`${field} must be at most ${limit} characters.`);
      return;
    }

    data[field] = trimmed || null;
  }

  readString('name', { required: true });
  readString('code', { required: true });
  readString('contactPerson');
  readString('phone');
  readString('alternatePhone');
  readString('cityArea');
  readString('customerType');

  if (body.address !== undefined) {
    if (body.address !== null && typeof body.address !== 'string') {
      errors.push('address must be a string.');
    } else {
      data.address = body.address ? body.address.trim() || null : null;
    }
  }

  // Dues carried over from before the shop was added to the app. Negative
  // is an advance. Two decimals, like every amount.
  if (body.openingBalance !== undefined && body.openingBalance !== null && body.openingBalance !== '') {
    const value = typeof body.openingBalance === 'number' ? body.openingBalance : Number(body.openingBalance);
    if (!Number.isFinite(value) || Math.abs(value) > 999999999999.99) {
      errors.push('openingBalance must be a number.');
    } else {
      data.openingBalance = Math.round(value * 100) / 100;
    }
  } else if (body.openingBalance === null || body.openingBalance === '') {
    data.openingBalance = 0;
  }

  if (partial && body.isActive !== undefined) {
    if (typeof body.isActive !== 'boolean') {
      errors.push('isActive must be a boolean.');
    } else {
      data.isActive = body.isActive;
    }
  }

  return { data, errors };
}

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const { data, errors } = validateCustomerPayload(req.body ?? {}, { partial: false });
    if (errors.length > 0) {
      throw new ApiError(400, errors[0], errors);
    }

    if (await findCustomerByCode(req.ownerId, data.code)) {
      throw new ApiError(409, 'Customer code already exists.');
    }

    let customer;
    try {
      customer = await createCustomer(req.ownerId, data);
    } catch (err) {
      if (err.code === '23505') {
        throw new ApiError(409, 'Customer code already exists.');
      }
      throw err;
    }

    res.status(201).json({ customer: toPublicCustomer(customer) });
  })
);

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);

    let isActive;
    if (req.query.isActive === 'true') {
      isActive = true;
    } else if (req.query.isActive === 'false') {
      isActive = false;
    } else if (req.query.isActive !== undefined) {
      throw new ApiError(400, 'isActive must be "true" or "false".');
    }

    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const cityArea = typeof req.query.cityArea === 'string' ? req.query.cityArea.trim() : '';

    // ?due=true - only shops that owe something, biggest debt first.
    const due = req.query.due === 'true';

    // ?ids=a,b,c - specific customers, for the route planner.
    let ids;
    if (typeof req.query.ids === 'string' && req.query.ids) {
      ids = req.query.ids.split(',').map((value) => value.trim());
      if (ids.length > 100 || ids.some((value) => !UUID_RE.test(value))) {
        throw new ApiError(400, 'ids must be a comma-separated list of up to 100 valid ids.');
      }
    }

    const { rows, total } = await listCustomers(req.ownerId, {
      search: search || undefined,
      isActive,
      cityArea: cityArea || undefined,
      due,
      ids,
      page,
      limit,
    });

    res.json({
      customers: rows.map(toPublicCustomer),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(Math.ceil(total / limit), 1),
      },
    });
  })
);

// GET /api/customers/areas - the city/areas in use, for the area filter:
// { areas: [{ area, customers }] }. Registered before /:id so "areas"
// isn't read as a customer id.
router.get(
  '/areas',
  asyncHandler(async (req, res) => {
    res.json({ areas: await listCustomerAreas(req.ownerId) });
  })
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    requireValidId(req.params.id);

    const customer = await findCustomerById(req.ownerId, req.params.id);
    if (!customer) {
      throw new ApiError(404, 'Customer not found.');
    }

    // The account alongside the customer: opening balance, billed, paid,
    // and the balance now (models/ledger.js).
    const account = await getCustomerBalance(req.ownerId, req.params.id);
    res.json({ customer: { ...toPublicCustomer(customer), balance: account.balance }, account });
  })
);

// GET /api/customers/:id/statement?page=&limit= - the shop's ledger:
// opening balance, submitted orders and payments with the running balance,
// newest first. { account, entries, pagination }
router.get(
  '/:id/statement',
  asyncHandler(async (req, res) => {
    requireValidId(req.params.id);

    const account = await getCustomerBalance(req.ownerId, req.params.id);
    if (!account) {
      throw new ApiError(404, 'Customer not found.');
    }

    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 500);
    const { rows, total } = await getCustomerStatement(req.ownerId, req.params.id, { page, limit });

    res.json({
      account,
      entries: rows,
      pagination: { page, limit, total, totalPages: Math.max(Math.ceil(total / limit), 1) },
    });
  })
);

router.put(
  '/:id',
  asyncHandler(async (req, res) => {
    requireValidId(req.params.id);

    const existing = await findCustomerById(req.ownerId, req.params.id);
    if (!existing) {
      throw new ApiError(404, 'Customer not found.');
    }

    const { data, errors } = validateCustomerPayload(req.body ?? {}, { partial: true });
    if (errors.length > 0) {
      throw new ApiError(400, errors[0], errors);
    }

    if (Object.keys(data).length === 0) {
      throw new ApiError(400, 'At least one field must be provided.');
    }

    if (data.code && data.code !== existing.code) {
      const codeOwner = await findCustomerByCode(req.ownerId, data.code);
      if (codeOwner && codeOwner.id !== existing.id) {
        throw new ApiError(409, 'Customer code already exists.');
      }
    }

    let updated;
    try {
      updated = await updateCustomer(req.ownerId, req.params.id, data);
    } catch (err) {
      if (err.code === '23505') {
        throw new ApiError(409, 'Customer code already exists.');
      }
      throw err;
    }

    res.json({ customer: toPublicCustomer(updated) });
  })
);

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    requireValidId(req.params.id);

    const updated = await deactivateCustomer(req.ownerId, req.params.id);
    if (!updated) {
      throw new ApiError(404, 'Customer not found.');
    }

    res.json({ customer: toPublicCustomer(updated) });
  })
);

export default router;
