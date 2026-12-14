import pool from '../config/db.js';
import { isPro, planOf } from '../utils/plan.js';

// A user row as the app sees it.
//
// An account is either an OWNER (workspace_id NULL: it registered, and its
// id is the workspace every business row is scoped by) or a TEAM MEMBER
// (workspace_id = the owner's id). A member books under the owner's
// company, so the branding and the plan are read from the owner's row:
// company_name, tagline, logo and pro_until below are the WORKSPACE's,
// whichever account is reading. Only the owner can change them.
//
// The owner's row is joined in every read, so nothing outside this file
// has to know which of the two an account is to get those values right.
const SELECT_FIELDS = `
  u.id, u.name, u.username, u.password_hash, u.phone, u.workspace_id,
  u.is_active, u.created_at, u.updated_at,
  COALESCE(w.company_name, u.company_name) AS company_name,
  CASE WHEN u.workspace_id IS NULL THEN u.tagline ELSE w.tagline END AS tagline,
  CASE WHEN u.workspace_id IS NULL THEN u.pro_until ELSE w.pro_until END AS pro_until,
  w.name AS workspace_owner_name,
  -- A member of a deactivated owner's workspace is locked out with it.
  COALESCE(w.is_active, true) AS workspace_active`;
// Plus the receipt logo, which can run to a few hundred KB: read only where
// the profile is sent back to the app, never on the per-request auth lookup.
const PROFILE_FIELDS = `${SELECT_FIELDS},
  CASE WHEN u.workspace_id IS NULL THEN u.logo ELSE w.logo END AS logo`;

const FROM = 'FROM users u LEFT JOIN users w ON w.id = u.workspace_id';

export async function findUserByUsername(username) {
  const { rows } = await pool.query(`SELECT ${PROFILE_FIELDS} ${FROM} WHERE u.username = $1`, [username]);
  return rows[0] || null;
}

export async function findUserById(id) {
  const { rows } = await pool.query(`SELECT ${SELECT_FIELDS} ${FROM} WHERE u.id = $1`, [id]);
  return rows[0] || null;
}

// The same user with the logo included - for responses that return the
// profile to the app.
export async function findUserProfileById(id) {
  const { rows } = await pool.query(`SELECT ${PROFILE_FIELDS} ${FROM} WHERE u.id = $1`, [id]);
  return rows[0] || null;
}

// The workspace an account works in: its own id for an owner, its owner's
// for a team member. Every business query is scoped by this.
export function workspaceOf(user) {
  return user.workspace_id ?? user.id;
}

export function isOwner(user) {
  return !user.workspace_id;
}

// Creates a booker. `passwordHash` must already be hashed — this layer
// never sees a plaintext password (PROJECT_SPEC.md §32). `workspaceId`
// makes the account a member of that owner's team; omitted, it is an owner.
export async function createUser({ name, username, passwordHash, phone, companyName, tagline, workspaceId }) {
  const { rows } = await pool.query(
    `INSERT INTO users (name, username, password_hash, phone, company_name, tagline, workspace_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id`,
    [name, username, passwordHash, phone ?? null, companyName ?? null, tagline ?? null, workspaceId ?? null]
  );
  return findUserProfileById(rows[0].id);
}

// Sets how the business presents itself: its name and the tagline printed
// under it on receipts. Owner-only (the route checks) - a member reads the
// owner's values. A null tagline clears it, and the receipt falls back to
// its default line.
//
// It lives on `users` because that is where registration captures it; there
// is no settings table and §27 warns against inventing one for two values.
export async function setCompanyProfile(userId, { companyName, tagline }) {
  const { rowCount } = await pool.query('UPDATE users SET company_name = $1, tagline = $2 WHERE id = $3', [
    companyName,
    tagline ?? null,
    userId,
  ]);
  return rowCount ? findUserProfileById(userId) : null;
}

// Sets (or, with null, removes) the account's receipt logo. Pro-only - the
// route checks the plan before calling this.
export async function setLogo(userId, logo) {
  const { rowCount } = await pool.query('UPDATE users SET logo = $1 WHERE id = $2', [logo, userId]);
  return rowCount ? findUserProfileById(userId) : null;
}

// Strips password_hash before a user record is ever sent in an API response.
export function toPublicUser(user) {
  return {
    id: user.id,
    name: user.name,
    username: user.username,
    phone: user.phone,
    // 'owner' registered the workspace and manages it; a 'member' books
    // inside it. Drives what the app offers (team, products, targets...).
    role: isOwner(user) ? 'owner' : 'member',
    // The owner's name, for a member ("Team of Ahmed Traders").
    workspaceOwnerName: user.workspace_owner_name ?? null,
    // The distribution business this booker works for — brands the sidebar
    // and the order receipt. Null on accounts created before the field
    // existed; the UI falls back rather than showing an empty header.
    companyName: user.company_name ?? null,
    // The line under the company name on receipts; null means "use the
    // default".
    tagline: user.tagline ?? null,
    // 'pro' while the workspace's pro_until is in the future, else 'free'
    // (utils/plan.js). A member has the owner's plan.
    plan: planOf(user),
    proUntil: user.pro_until ?? null,
    // The receipt logo, only while Pro: a lapsed subscription keeps the
    // stored logo (it comes back on renewal) but stops printing it. Null
    // on rows read without it, e.g. the per-request auth user.
    logo: isPro(user) ? (user.logo ?? null) : null,
    isActive: user.is_active,
    createdAt: user.created_at,
    updatedAt: user.updated_at,
  };
}
