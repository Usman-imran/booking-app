import pool from '../config/db.js';
import ApiError from '../utils/ApiError.js';
import { VALID_SALE } from './report.js';

// Customer balances and payments: what each shop owes the distributor.
//
//     balance = opening balance + submitted orders - payments (not voided)
//
// That is the ONE definition. The orders side is models/report.js's own
// VALID_SALE condition, so a shop is billed for exactly what Sales Reports
// count as sold: drafts and cancelled orders owe nothing. Nothing here is
// stored as a running total - every figure is summed from the rows - so a
// cancelled order or a voided payment moves the balance by itself.
//
// Everything is scoped by the workspace (ownerId) like the rest of the
// data: a customer id or payment id from another workspace behaves as if
// it didn't exist.

const BILLED_SQL = `COALESCE((
  SELECT SUM(o.total) FROM orders o
   WHERE o.customer_id = c.id AND o.owner_id = c.owner_id AND ${VALID_SALE}
), 0)`;

const PAID_SQL = `COALESCE((
  SELECT SUM(p.amount) FROM payments p
   WHERE p.customer_id = c.id AND p.owner_id = c.owner_id AND p.voided_at IS NULL
), 0)`;

// A customer's balance as a SQL expression over `customers c`, for lists
// that show or filter on it.
export const BALANCE_SQL = `(c.opening_balance + ${BILLED_SQL} - ${PAID_SQL})`;

export const PAYMENT_METHODS = ['cash', 'bank', 'cheque', 'online', 'other'];

const PAYMENT_FIELDS = `p.id, p.owner_id, p.customer_id, p.received_by, p.amount, p.method, p.reference,
  p.notes, p.paid_on::text AS paid_on, p.client_ref, p.voided_at, p.voided_by, p.void_reason, p.created_at,
  c.name AS customer_name, c.code AS customer_code,
  r.name AS received_by_name, v.name AS voided_by_name`;

const PAYMENT_JOINS = `FROM payments p
  JOIN customers c ON c.id = p.customer_id
  JOIN users r ON r.id = p.received_by
  LEFT JOIN users v ON v.id = p.voided_by`;

function toMoney(value) {
  return Math.round(Number(value ?? 0) * 100) / 100;
}

// Opening balance, everything billed, everything paid, and what is left.
export async function getCustomerBalance(ownerId, customerId) {
  const { rows } = await pool.query(
    `SELECT c.opening_balance, ${BILLED_SQL} AS billed, ${PAID_SQL} AS paid, ${BALANCE_SQL} AS balance
       FROM customers c
      WHERE c.owner_id = $1 AND c.id = $2`,
    [ownerId, customerId]
  );
  const row = rows[0];
  if (!row) return null;
  return {
    openingBalance: toMoney(row.opening_balance),
    billed: toMoney(row.billed),
    paid: toMoney(row.paid),
    balance: toMoney(row.balance),
  };
}

// A customer's statement: the opening balance, every submitted order and
// every payment, oldest first, each with the balance after it - newest
// page first, the way a ledger is read on a phone.
//
// Voided payments are listed (with their void details) so the statement
// explains itself, but they move the balance by zero. Cancelled orders
// aren't listed: they never were a debt.
export async function getCustomerStatement(ownerId, customerId, { page, limit }) {
  const entries = `
    SELECT 'opening' AS type, NULL::uuid AS id, c.created_at::date AS entry_date, c.created_at AS entry_at,
           'Opening balance' AS description, NULL::text AS reference,
           GREATEST(c.opening_balance, 0) AS debit, GREATEST(-c.opening_balance, 0) AS credit,
           false AS voided
      FROM customers c
     WHERE c.owner_id = $1 AND c.id = $2 AND c.opening_balance <> 0
    UNION ALL
    SELECT 'order', o.id, o.submitted_at::date, o.submitted_at,
           'Order', o.order_number, o.total, 0, false
      FROM orders o
     WHERE o.owner_id = $1 AND o.customer_id = $2 AND ${VALID_SALE}
    UNION ALL
    SELECT 'payment', p.id, p.paid_on, p.created_at,
           'Payment (' || p.method || ')', p.reference, 0, p.amount, p.voided_at IS NOT NULL
      FROM payments p
     WHERE p.owner_id = $1 AND p.customer_id = $2`;

  const countResult = await pool.query(`SELECT COUNT(*)::int AS total FROM (${entries}) e`, [ownerId, customerId]);

  const { rows } = await pool.query(
    `SELECT *, SUM(CASE WHEN voided THEN 0 ELSE debit - credit END)
                 OVER (ORDER BY entry_date, entry_at, type ROWS UNBOUNDED PRECEDING) AS running_balance
       FROM (${entries}) e
      ORDER BY entry_date DESC, entry_at DESC, type DESC
      LIMIT $3 OFFSET $4`,
    [ownerId, customerId, limit, (page - 1) * limit]
  );

  return {
    rows: rows.map((row) => ({
      type: row.type,
      id: row.id,
      date: row.entry_date instanceof Date ? row.entry_date.toISOString().slice(0, 10) : String(row.entry_date),
      at: row.entry_at,
      description: row.description,
      reference: row.reference,
      debit: toMoney(row.debit),
      credit: toMoney(row.credit),
      voided: row.voided,
      balance: toMoney(row.running_balance),
    })),
    total: countResult.rows[0].total,
  };
}

// The workspace's receivables: what all shops owe together, and how many
// shops owe anything. Shops in credit (an advance) don't offset the rest.
export async function getReceivablesSummary(ownerId) {
  const { rows } = await pool.query(
    `SELECT COALESCE(SUM(balance) FILTER (WHERE balance > 0), 0) AS outstanding,
            COUNT(*) FILTER (WHERE balance > 0)::int AS customers_due
       FROM (SELECT ${BALANCE_SQL} AS balance FROM customers c WHERE c.owner_id = $1) b`,
    [ownerId]
  );
  return { outstanding: toMoney(rows[0].outstanding), customersDue: rows[0].customers_due };
}

// Money collected in a period (inclusive dates), optionally by one booker.
export async function getCollections({ ownerId, receivedBy, dateFrom, dateTo }) {
  const params = [ownerId];
  const conditions = ['owner_id = $1', 'voided_at IS NULL'];
  if (receivedBy) {
    params.push(receivedBy);
    conditions.push(`received_by = $${params.length}`);
  }
  if (dateFrom) {
    params.push(dateFrom);
    conditions.push(`paid_on >= $${params.length}::date`);
  }
  if (dateTo) {
    params.push(dateTo);
    conditions.push(`paid_on <= $${params.length}::date`);
  }
  const { rows } = await pool.query(
    `SELECT COALESCE(SUM(amount), 0) AS amount, COUNT(*)::int AS payments
       FROM payments WHERE ${conditions.join(' AND ')}`,
    params
  );
  return { amount: toMoney(rows[0].amount), payments: rows[0].payments };
}

export async function findPaymentById(ownerId, id) {
  const { rows } = await pool.query(`SELECT ${PAYMENT_FIELDS} ${PAYMENT_JOINS} WHERE p.owner_id = $1 AND p.id = $2`, [
    ownerId,
    id,
  ]);
  return rows[0] || null;
}

export async function findPaymentIdByClientRef(receivedBy, clientRef) {
  const { rows } = await pool.query('SELECT id FROM payments WHERE received_by = $1 AND client_ref = $2', [
    receivedBy,
    clientRef,
  ]);
  return rows[0]?.id ?? null;
}

// Records money received from a shop. The customer must be the workspace's
// own; an inactive customer can still pay off what it owes.
export async function createPayment({ ownerId, receivedBy, customerId, amount, method, reference, notes, paidOn, clientRef }) {
  const { rows: customerRows } = await pool.query('SELECT id FROM customers WHERE owner_id = $1 AND id = $2', [
    ownerId,
    customerId,
  ]);
  if (!customerRows[0]) {
    throw new ApiError(400, 'Customer not found.');
  }

  const { rows } = await pool.query(
    `INSERT INTO payments (owner_id, customer_id, received_by, amount, method, reference, notes, paid_on, client_ref)
     VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8::date, CURRENT_DATE), $9)
     RETURNING id`,
    [ownerId, customerId, receivedBy, amount, method, reference ?? null, notes ?? null, paidOn ?? null, clientRef ?? null]
  );
  return findPaymentById(ownerId, rows[0].id);
}

// Payments newest first, with customer / collector / date filters.
export async function listPayments(ownerId, { customerId, receivedBy, dateFrom, dateTo, includeVoided, page, limit }) {
  const params = [ownerId];
  const conditions = ['p.owner_id = $1'];
  if (customerId) {
    params.push(customerId);
    conditions.push(`p.customer_id = $${params.length}`);
  }
  if (receivedBy) {
    params.push(receivedBy);
    conditions.push(`p.received_by = $${params.length}`);
  }
  if (dateFrom) {
    params.push(dateFrom);
    conditions.push(`p.paid_on >= $${params.length}::date`);
  }
  if (dateTo) {
    params.push(dateTo);
    conditions.push(`p.paid_on <= $${params.length}::date`);
  }
  if (!includeVoided) conditions.push('p.voided_at IS NULL');

  const where = `WHERE ${conditions.join(' AND ')}`;
  const countResult = await pool.query(
    `SELECT COUNT(*)::int AS total, COALESCE(SUM(p.amount) FILTER (WHERE p.voided_at IS NULL), 0) AS amount
       FROM payments p ${where}`,
    params
  );
  const { rows } = await pool.query(
    `SELECT ${PAYMENT_FIELDS} ${PAYMENT_JOINS} ${where}
      ORDER BY p.paid_on DESC, p.created_at DESC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, (page - 1) * limit]
  );
  return { rows, total: countResult.rows[0].total, amount: toMoney(countResult.rows[0].amount) };
}

// Takes a payment out of the balance, keeping it on the record. The row is
// locked so two voids can't both record themselves.
export async function voidPayment({ ownerId, paymentId, actorId, reason, onlyIfReceivedBy }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      'SELECT id, received_by, voided_at FROM payments WHERE owner_id = $1 AND id = $2 FOR UPDATE',
      [ownerId, paymentId]
    );
    const payment = rows[0];
    if (!payment || (onlyIfReceivedBy && payment.received_by !== onlyIfReceivedBy)) {
      throw new ApiError(404, 'Payment not found.');
    }
    if (payment.voided_at) {
      throw new ApiError(409, 'This payment has already been voided.');
    }
    await client.query('UPDATE payments SET voided_at = now(), voided_by = $1, void_reason = $2 WHERE id = $3', [
      actorId,
      reason ?? null,
      paymentId,
    ]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  return findPaymentById(ownerId, paymentId);
}

export function toPublicPayment(row) {
  return {
    id: row.id,
    customerId: row.customer_id,
    customer: { id: row.customer_id, name: row.customer_name, code: row.customer_code },
    receivedBy: { id: row.received_by, name: row.received_by_name },
    amount: toMoney(row.amount),
    method: row.method,
    reference: row.reference,
    notes: row.notes,
    paidOn: row.paid_on,
    voided: Boolean(row.voided_at),
    voidedAt: row.voided_at,
    voidedByName: row.voided_by_name ?? null,
    voidReason: row.void_reason,
    createdAt: row.created_at,
  };
}
