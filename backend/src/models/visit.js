import pool from '../config/db.js';
import ApiError from '../utils/ApiError.js';
import { APP_TIMEZONE } from '../utils/plan.js';
import { BALANCE_SQL } from './ledger.js';

// Visit planning: a booker's route for a day (see the add-visits migration).
//
// Scoped like everything else: `ownerId` is the workspace, and `bookerId`
// is whose route. A team member only ever reads and changes their own
// route; the owner may plan anyone's (the routes check who is asking).

const VISIT_FIELDS = `v.id, v.booker_id, v.customer_id, v.visit_date::text AS visit_date, v.position, v.status,
  v.note, v.order_id, v.completed_at, v.created_at,
  c.name AS customer_name, c.code AS customer_code, c.phone AS customer_phone,
  c.alternate_phone AS customer_alternate_phone, c.address AS customer_address,
  c.city_area AS customer_city_area, c.contact_person AS customer_contact_person,
  c.is_active AS customer_is_active, ${BALANCE_SQL} AS customer_balance,
  o.order_number, o.total AS order_total, o.status AS order_status`;

const VISIT_JOINS = `FROM visits v
  JOIN customers c ON c.id = v.customer_id
  LEFT JOIN orders o ON o.id = v.order_id`;

export const VISIT_STATUSES = ['planned', 'visited', 'skipped'];
// The most shops one route can hold - far more than a day's walk.
export const MAX_VISITS_PER_DAY = 150;

export async function listVisits({ ownerId, bookerId, date }) {
  const { rows } = await pool.query(
    `SELECT ${VISIT_FIELDS} ${VISIT_JOINS}
      WHERE v.owner_id = $1 AND v.booker_id = $2 AND v.visit_date = $3::date
      ORDER BY v.position ASC, v.created_at ASC`,
    [ownerId, bookerId, date]
  );
  return rows;
}

export async function findVisit(ownerId, id) {
  const { rows } = await pool.query(`SELECT ${VISIT_FIELDS} ${VISIT_JOINS} WHERE v.owner_id = $1 AND v.id = $2`, [
    ownerId,
    id,
  ]);
  return rows[0] || null;
}

// Appends shops to the end of a route, skipping any already on it. Returns
// how many were actually added. Customers must belong to the workspace.
export async function addVisits({ ownerId, bookerId, date, customerIds, createdBy }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // One planner per route at a time, so positions stay contiguous.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`visits:${bookerId}:${date}`]);

    const { rows: valid } = await client.query(
      'SELECT id FROM customers WHERE owner_id = $1 AND id = ANY($2::uuid[])',
      [ownerId, customerIds]
    );
    if (valid.length !== new Set(customerIds).size) {
      throw new ApiError(400, 'One or more customers were not found.');
    }

    const { rows: current } = await client.query(
      'SELECT COUNT(*)::int AS n, COALESCE(MAX(position), -1) AS last FROM visits WHERE booker_id = $1 AND visit_date = $2::date',
      [bookerId, date]
    );
    let position = current[0].last + 1;
    let added = 0;
    for (const customerId of [...new Set(customerIds)]) {
      if (current[0].n + added >= MAX_VISITS_PER_DAY) {
        throw new ApiError(400, `A route can hold at most ${MAX_VISITS_PER_DAY} shops.`);
      }
      const { rowCount } = await client.query(
        `INSERT INTO visits (owner_id, booker_id, customer_id, visit_date, position, created_by)
         VALUES ($1, $2, $3, $4::date, $5, $6)
         ON CONFLICT (booker_id, visit_date, customer_id) DO NOTHING`,
        [ownerId, bookerId, customerId, date, position, createdBy]
      );
      if (rowCount) {
        added += 1;
        position += 1;
      }
    }
    await client.query('COMMIT');
    return added;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// Marks a visit visited or skipped (with an optional note), or back to
// planned. A visit already linked to an order stays visited.
export async function setVisitStatus({ ownerId, id, status, note }) {
  const { rows } = await pool.query(
    `UPDATE visits
        SET status = $3::text,
            note = CASE WHEN $4::boolean THEN $5 ELSE note END,
            completed_at = CASE WHEN $3::text = 'planned' THEN NULL ELSE COALESCE(completed_at, now()) END
      WHERE owner_id = $1 AND id = $2
      RETURNING id`,
    [ownerId, id, status, note !== undefined, note ?? null]
  );
  return rows[0] ? findVisit(ownerId, id) : null;
}

export async function deleteVisit(ownerId, id) {
  const { rows } = await pool.query('DELETE FROM visits WHERE owner_id = $1 AND id = $2 RETURNING id', [ownerId, id]);
  return Boolean(rows[0]);
}

// Puts a route in the given order. `ids` must be exactly the route's
// visits; anything else is refused rather than half-applied.
export async function reorderVisits({ ownerId, bookerId, date, ids }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      'SELECT id FROM visits WHERE owner_id = $1 AND booker_id = $2 AND visit_date = $3::date FOR UPDATE',
      [ownerId, bookerId, date]
    );
    const existing = new Set(rows.map((row) => row.id));
    if (ids.length !== existing.size || new Set(ids).size !== ids.length || ids.some((id) => !existing.has(id))) {
      throw new ApiError(400, "ids must list every visit on the route exactly once.");
    }
    await client.query(
      `UPDATE visits v SET position = o.ordinality - 1
         FROM unnest($1::uuid[]) WITH ORDINALITY AS o(id, ordinality)
        WHERE v.id = o.id`,
      [ids]
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// Copies one day's route onto another (last Monday's beat onto this
// Monday), as fresh planned visits. Shops already on the target day are
// left alone. Returns how many were added.
export async function copyRoute({ ownerId, bookerId, fromDate, toDate, createdBy }) {
  const { rows } = await pool.query(
    `SELECT v.customer_id FROM visits v JOIN customers c ON c.id = v.customer_id
      WHERE v.owner_id = $1 AND v.booker_id = $2 AND v.visit_date = $3::date AND c.is_active
      ORDER BY v.position`,
    [ownerId, bookerId, fromDate]
  );
  if (rows.length === 0) return 0;
  return addVisits({ ownerId, bookerId, date: toDate, customerIds: rows.map((row) => row.customer_id), createdBy });
}

// Called after an order is submitted: the shop's planned visit on the
// booker's route for today becomes visited, linked to the order.
export async function markVisitedByOrder({ ownerId, bookerId, customerId, orderId }) {
  await pool.query(
    `UPDATE visits
        SET status = 'visited', order_id = $4, completed_at = COALESCE(completed_at, now())
      WHERE owner_id = $1 AND booker_id = $2 AND customer_id = $3
        AND visit_date = (now() AT TIME ZONE $5)::date
        AND order_id IS NULL`,
    [ownerId, bookerId, customerId, orderId, APP_TIMEZONE]
  );
}

// How each booker's route went on a day - the owner's overview of the team.
export async function summarizeRoutes({ ownerId, date }) {
  const { rows } = await pool.query(
    `SELECT u.id AS booker_id, u.name AS booker_name,
            COUNT(v.id)::int AS planned,
            COUNT(v.id) FILTER (WHERE v.status = 'visited')::int AS visited,
            COUNT(v.id) FILTER (WHERE v.status = 'skipped')::int AS skipped,
            COUNT(v.order_id)::int AS orders
       FROM users u
       LEFT JOIN visits v ON v.booker_id = u.id AND v.visit_date = $2::date AND v.owner_id = $1
      WHERE (u.id = $1 OR u.workspace_id = $1) AND u.is_active
      GROUP BY u.id, u.name
      ORDER BY (u.id = $1) DESC, u.name`,
    [ownerId, date]
  );
  return rows.map((row) => ({
    bookerId: row.booker_id,
    bookerName: row.booker_name,
    planned: row.planned,
    visited: row.visited,
    skipped: row.skipped,
    orders: row.orders,
  }));
}

export function toPublicVisit(row) {
  return {
    id: row.id,
    bookerId: row.booker_id,
    date: row.visit_date,
    position: row.position,
    status: row.status,
    note: row.note,
    completedAt: row.completed_at,
    customer: {
      id: row.customer_id,
      name: row.customer_name,
      code: row.customer_code,
      phone: row.customer_phone,
      alternatePhone: row.customer_alternate_phone,
      address: row.customer_address,
      cityArea: row.customer_city_area,
      contactPerson: row.customer_contact_person,
      isActive: row.customer_is_active,
      balance: Number(row.customer_balance ?? 0),
    },
    order: row.order_id
      ? { id: row.order_id, orderNumber: row.order_number, total: Number(row.order_total), status: row.order_status }
      : null,
  };
}
