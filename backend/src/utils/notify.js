import pool from '../config/db.js';

// Notifications: the in-app feed, plus a push to every device the user is
// signed in on.
//
// Every notification is written to the `notifications` table first. That
// is the source of truth - the bell on the Home screen reads it - so a
// notification still arrives on a phone where push isn't set up, permission
// was refused, or the push service is down. The push is a best-effort
// nudge on top, sent through Expo's push service (which relays to FCM /
// APNs for us: no Firebase SDK on the server).
//
// Nothing in here may fail the request that caused it: callers fire and
// forget, and every error ends in a log line.

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
// Set EXPO_ACCESS_TOKEN if "enhanced push security" is turned on for the
// Expo project; without it, pushes are sent unauthenticated (the default).
const EXPO_ACCESS_TOKEN = process.env.EXPO_ACCESS_TOKEN || '';
// Off in tests and local runs that shouldn't reach the internet.
const PUSH_DISABLED = process.env.PUSH_DISABLED === 'true';

function formatRs(value) {
  return `Rs ${Number(value).toLocaleString('en-PK', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

async function sendPush(userIds, { title, body, data }) {
  if (PUSH_DISABLED || userIds.length === 0) return;

  const { rows } = await pool.query('SELECT token FROM push_tokens WHERE user_id = ANY($1::uuid[])', [userIds]);
  if (rows.length === 0) return;

  const messages = rows.map((row) => ({ to: row.token, title, body, data, sound: 'default', channelId: 'default' }));
  const response = await fetch(EXPO_PUSH_URL, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...(EXPO_ACCESS_TOKEN ? { Authorization: `Bearer ${EXPO_ACCESS_TOKEN}` } : {}),
    },
    body: JSON.stringify(messages),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    console.warn(`Push send failed with status ${response.status}`);
    return;
  }

  // A ticket per message, in order. A token the service no longer knows
  // (app uninstalled, signed out elsewhere) is dropped so it isn't retried
  // forever.
  const result = await response.json().catch(() => null);
  const stale = (result?.data ?? [])
    .map((ticket, index) => (ticket?.details?.error === 'DeviceNotRegistered' ? messages[index].to : null))
    .filter(Boolean);
  if (stale.length > 0) {
    await pool.query('DELETE FROM push_tokens WHERE token = ANY($1::text[])', [stale]);
  }
}

// Stores one notification per user, then pushes it.
export async function notify(userIds, { type, title, body, data = {} }) {
  const ids = [...new Set(userIds.filter(Boolean))];
  if (ids.length === 0) return;

  await pool.query(
    `INSERT INTO notifications (user_id, type, title, body, data)
     SELECT unnest($1::uuid[]), $2, $3, $4, $5::jsonb`,
    [ids, type, title.slice(0, 150), body.slice(0, 500), JSON.stringify(data)]
  );

  try {
    await sendPush(ids, { title, body, data: { ...data, type } });
  } catch (err) {
    console.warn('Push send failed:', err.message);
  }
}

// A team member submitted an order: tell the owner.
export async function notifyOrderSubmitted({ ownerId, booker, orderId }) {
  const { rows } = await pool.query(
    `SELECT o.order_number, o.total, c.name AS customer_name
       FROM orders o JOIN customers c ON c.id = o.customer_id
      WHERE o.id = $1 AND o.owner_id = $2`,
    [orderId, ownerId]
  );
  const order = rows[0];
  if (!order) return;
  await notify([ownerId], {
    type: 'order_submitted',
    title: `New order from ${booker.name}`,
    body: `${order.order_number} · ${order.customer_name} · ${formatRs(order.total)}`,
    data: { orderId },
  });
}

// A team member recorded a payment: tell the owner.
export async function notifyPaymentRecorded({ ownerId, collector, payment }) {
  await notify([ownerId], {
    type: 'payment_received',
    title: `${collector.name} collected ${formatRs(payment.amount)}`,
    body: `${payment.customer_name} · ${payment.method}${payment.reference ? ` · ${payment.reference}` : ''}`,
    data: { customerId: payment.customer_id, paymentId: payment.id },
  });
}

// The owner planned shops on a team member's route.
export async function notifyRoutePlanned({ bookerId, plannerName, date, count }) {
  await notify([bookerId], {
    type: 'route_planned',
    title: 'Your route was updated',
    body: `${plannerName} added ${count} shop${count === 1 ? '' : 's'} to your route for ${date}.`,
    data: { date },
  });
}
