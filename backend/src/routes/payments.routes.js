import { Router } from 'express';
import asyncHandler from '../utils/asyncHandler.js';
import ApiError from '../utils/ApiError.js';
import authenticate from '../middleware/authenticate.js';
import {
  createPayment,
  findPaymentById,
  findPaymentIdByClientRef,
  getCustomerBalance,
  listPayments,
  PAYMENT_METHODS,
  toPublicPayment,
  voidPayment,
} from '../models/ledger.js';
import { notifyPaymentRecorded } from '../utils/notify.js';
import { isValidDateString, optionalString, pagination, readPaging, UUID_RE } from '../utils/validate.js';

const router = Router();

// Money received from shops (see models/ledger.js). Anyone in the workspace
// can record a payment - collecting is part of a booker's round. The owner
// sees every payment; a team member sees the ones they collected.
router.use(authenticate);

const MAX_AMOUNT = 999999999999.99;

function requireValidId(id) {
  if (!UUID_RE.test(id)) throw new ApiError(400, 'Invalid payment id.');
}

// POST /api/payments
// Body: { customerId, amount, method?, reference?, notes?, paidOn?, clientRef? }
// Returns { payment, account } - the customer's balance after it.
router.post(
  '/',
  asyncHandler(async (req, res) => {
    const body = req.body ?? {};
    const errors = [];

    if (typeof body.customerId !== 'string' || !UUID_RE.test(body.customerId)) {
      errors.push('customerId is required and must be a valid id.');
    }

    const amount = typeof body.amount === 'number' ? body.amount : Number(body.amount);
    if (body.amount === undefined || body.amount === null || body.amount === '' || !Number.isFinite(amount)) {
      errors.push('amount is required and must be a number.');
    } else if (amount <= 0) {
      errors.push('amount must be greater than 0.');
    } else if (amount > MAX_AMOUNT) {
      errors.push('amount is too large.');
    }

    const method = body.method ?? 'cash';
    if (!PAYMENT_METHODS.includes(method)) {
      errors.push(`method must be one of: ${PAYMENT_METHODS.join(', ')}.`);
    }

    const reference = optionalString(body.reference, 'reference', 100, errors);
    const notes = optionalString(body.notes, 'notes', 500, errors);

    let paidOn = null;
    if (body.paidOn !== undefined && body.paidOn !== null && body.paidOn !== '') {
      if (!isValidDateString(body.paidOn)) {
        errors.push('paidOn must be a valid date in YYYY-MM-DD format.');
      } else if (body.paidOn > new Date(Date.now() + 86400000).toISOString().slice(0, 10)) {
        // A day's grace for timezones; a payment can't be in the future.
        errors.push('paidOn cannot be in the future.');
      } else {
        paidOn = body.paidOn;
      }
    }

    const clientRef = body.clientRef ?? null;
    if (clientRef !== null && (typeof clientRef !== 'string' || !UUID_RE.test(clientRef))) {
      errors.push('clientRef must be a valid id.');
    }

    if (errors.length > 0) throw new ApiError(400, errors[0], errors);

    // A retried save answers with the payment the first attempt recorded.
    if (clientRef) {
      const existingId = await findPaymentIdByClientRef(req.user.id, clientRef);
      if (existingId) {
        const existing = await findPaymentById(req.ownerId, existingId);
        const account = await getCustomerBalance(req.ownerId, existing.customer_id);
        return res.status(200).json({ payment: toPublicPayment(existing), account, replayed: true });
      }
    }

    let payment;
    try {
      payment = await createPayment({
        ownerId: req.ownerId,
        receivedBy: req.user.id,
        customerId: body.customerId,
        amount: Math.round(amount * 100) / 100,
        method,
        reference,
        notes,
        paidOn,
        clientRef,
      });
    } catch (err) {
      if (err.code === '23505' && err.constraint === 'payments_collector_client_ref_key') {
        const existingId = await findPaymentIdByClientRef(req.user.id, clientRef);
        const existing = await findPaymentById(req.ownerId, existingId);
        const account = await getCustomerBalance(req.ownerId, existing.customer_id);
        return res.status(200).json({ payment: toPublicPayment(existing), account, replayed: true });
      }
      throw err;
    }

    if (!req.isOwner) {
      notifyPaymentRecorded({ ownerId: req.ownerId, collector: req.user, payment }).catch((err) =>
        console.error('Could not send the payment notification', err.message)
      );
    }

    const account = await getCustomerBalance(req.ownerId, payment.customer_id);
    res.status(201).json({ payment: toPublicPayment(payment), account });
  })
);

// GET /api/payments?customerId=&receivedBy=&dateFrom=&dateTo=&includeVoided=&page=&limit=
// { payments, totalAmount (not voided), pagination }
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { customerId, dateFrom, dateTo } = req.query;
    if (customerId !== undefined && !UUID_RE.test(customerId)) {
      throw new ApiError(400, 'customerId must be a valid id.');
    }
    for (const [field, value] of [
      ['dateFrom', dateFrom],
      ['dateTo', dateTo],
    ]) {
      if (value !== undefined && !isValidDateString(value)) {
        throw new ApiError(400, `${field} must be a valid date in YYYY-MM-DD format.`);
      }
    }

    // A member sees only what they collected - except on one customer's
    // statement, where the whole account is shown.
    let receivedBy = req.isOwner || customerId ? undefined : req.user.id;
    if (req.isOwner && req.query.receivedBy !== undefined) {
      if (!UUID_RE.test(req.query.receivedBy)) throw new ApiError(400, 'receivedBy must be a valid id.');
      receivedBy = req.query.receivedBy;
    }

    const { page, limit } = readPaging(req.query, { defaultLimit: 25 });
    const { rows, total, amount } = await listPayments(req.ownerId, {
      customerId,
      receivedBy,
      dateFrom,
      dateTo,
      includeVoided: req.query.includeVoided === 'true',
      page,
      limit,
    });

    res.json({ payments: rows.map(toPublicPayment), totalAmount: amount, pagination: pagination(page, limit, total) });
  })
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    requireValidId(req.params.id);
    const payment = await findPaymentById(req.ownerId, req.params.id);
    if (!payment) throw new ApiError(404, 'Payment not found.');
    res.json({ payment: toPublicPayment(payment) });
  })
);

// POST /api/payments/:id/void - Body: { reason? }
// The owner can void any payment; a team member only one they collected.
// The payment stays on the record, out of the balance.
router.post(
  '/:id/void',
  asyncHandler(async (req, res) => {
    requireValidId(req.params.id);
    const errors = [];
    const reason = optionalString(req.body?.reason, 'reason', 300, errors);
    if (errors.length > 0) throw new ApiError(400, errors[0], errors);

    const payment = await voidPayment({
      ownerId: req.ownerId,
      paymentId: req.params.id,
      actorId: req.user.id,
      reason,
      onlyIfReceivedBy: req.isOwner ? null : req.user.id,
    });
    const account = await getCustomerBalance(req.ownerId, payment.customer_id);
    res.json({ payment: toPublicPayment(payment), account });
  })
);

export default router;
