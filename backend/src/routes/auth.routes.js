import { Router } from 'express';
import asyncHandler from '../utils/asyncHandler.js';
import ApiError from '../utils/ApiError.js';
import authenticate, { requireOwner } from '../middleware/authenticate.js';
import {
  createUser,
  findUserByUsername,
  findUserProfileById,
  setCompanyProfile,
  setLogo,
  toPublicUser,
} from '../models/user.js';
import { getPlanSummary, isPro } from '../utils/plan.js';
import { hashPassword, verifyPassword } from '../utils/password.js';
import { signAuthToken } from '../utils/jwt.js';

const router = Router();

const FIELD_LIMITS = { name: 150, username: 50, companyName: 150, tagline: 150, phone: 20 };
const MIN_PASSWORD_LENGTH = 8;

function readRequiredString(body, field, errors) {
  const value = body[field];
  if (typeof value !== 'string' || !value.trim()) {
    errors.push(`${field} is required.`);
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length > FIELD_LIMITS[field]) {
    errors.push(`${field} must be at most ${FIELD_LIMITS[field]} characters.`);
    return null;
  }
  return trimmed;
}

// An optional short text field: absent, null or blank all mean "none"
// (returned as null); otherwise it is trimmed and length-checked.
function readOptionalString(body, field, errors) {
  const value = body[field];
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') {
    errors.push(`${field} must be a string.`);
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length > FIELD_LIMITS[field]) {
    errors.push(`${field} must be at most ${FIELD_LIMITS[field]} characters.`);
    return null;
  }
  return trimmed || null;
}

// Registration is open: anyone who reaches the app can create an account
// and is signed straight in. Each account is its own isolated workspace —
// its customers, products, orders and targets are visible to it alone.
//
// POST /api/auth/register
// Body: { name, username, password, companyName, tagline?, phone? }
router.post(
  '/register',
  asyncHandler(async (req, res) => {
    const body = req.body ?? {};
    const errors = [];

    const name = readRequiredString(body, 'name', errors);
    const username = readRequiredString(body, 'username', errors);
    // Required, per the branding it drives: an account with no company name
    // would print a generic receipt.
    const companyName = readRequiredString(body, 'companyName', errors);
    // Optional: the line under the company name on receipts.
    const tagline = readOptionalString(body, 'tagline', errors);

    const password = body.password;
    if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
      errors.push(`password is required and must be at least ${MIN_PASSWORD_LENGTH} characters.`);
    }

    const phone = readOptionalString(body, 'phone', errors);

    if (errors.length > 0) {
      throw new ApiError(400, errors[0], errors);
    }

    if (await findUserByUsername(username)) {
      throw new ApiError(409, 'That username is already taken.');
    }

    let user;
    try {
      user = await createUser({
        name,
        username,
        passwordHash: await hashPassword(password),
        phone,
        companyName,
        tagline,
      });
    } catch (err) {
      // Lost a race with a concurrent registration for the same username.
      if (err.code === '23505') {
        throw new ApiError(409, 'That username is already taken.');
      }
      throw err;
    }

    // Signed straight in, so signing up doesn't need a second step.
    const token = signAuthToken({ sub: user.id, companyName: user.company_name });

    res.status(201).json({ token, user: toPublicUser(user) });
  })
);

router.post(
  '/login',
  asyncHandler(async (req, res) => {
    const { username, password } = req.body ?? {};

    if (typeof username !== 'string' || !username.trim() || typeof password !== 'string' || !password) {
      throw new ApiError(400, 'Username and password are required.');
    }

    const user = await findUserByUsername(username.trim());

    if (!user || !(await verifyPassword(password, user.password_hash))) {
      throw new ApiError(401, 'Invalid username or password.');
    }

    if (!user.is_active) {
      throw new ApiError(403, 'This account is inactive.');
    }
    if (!user.workspace_active) {
      throw new ApiError(403, "Your company's account is inactive. Contact the account owner.");
    }

    // `sub` is what the middleware actually trusts — it re-reads the user
    // on every request, so the company name here is a convenience for
    // anything inspecting the token, never the source of truth.
    const token = signAuthToken({ sub: user.id, companyName: user.company_name });

    res.json({ token, user: toPublicUser(user) });
  })
);

router.get(
  '/me',
  authenticate,
  asyncHandler(async (req, res) => {
    // Re-read with the logo, which the per-request auth lookup leaves out.
    const user = await findUserProfileById(req.user.id);
    res.json({ user: toPublicUser(user ?? req.user) });
  })
);

// GET /api/auth/plan - the account's plan and today's usage against it:
// { plan, proUntil, dailyOrderLimit (null = unlimited), ordersToday, resetsAt }
router.get(
  '/plan',
  authenticate,
  asyncHandler(async (req, res) => {
    res.json(await getPlanSummary(req.user));
  })
);

// PUT /api/auth/company — rename the business and/or set its tagline.
// Body: { companyName, tagline? } — a missing, null or blank tagline clears
// it, so the receipt goes back to its default line.
//
// An application-level setting (PROJECT_SPEC.md §24), not a business record:
// it changes what the app calls itself in the sidebar and at the top of
// every order receipt. Nothing about customers, products or orders moves.
//
// It applies to the signed-in workspace only, so nobody's rename can touch
// anyone else's branding; the owner's team sees the new name at once.
//
// Historical receipts are NOT rewritten: a receipt is generated from the
// current name each time it is exported, so re-exporting an old order shows
// the new name. The order's own commercial values are untouched (§16).
//
// Owner-only: a team member prints the owner's branding and can't change it.
router.put(
  '/company',
  authenticate,
  requireOwner,
  asyncHandler(async (req, res) => {
    const raw = req.body?.companyName;

    if (typeof raw !== 'string' || !raw.trim()) {
      throw new ApiError(400, 'companyName is required.');
    }

    const companyName = raw.trim();
    if (companyName.length > FIELD_LIMITS.companyName) {
      throw new ApiError(400, `companyName must be at most ${FIELD_LIMITS.companyName} characters.`);
    }

    const errors = [];
    const tagline = readOptionalString(req.body ?? {}, 'tagline', errors);
    if (errors.length > 0) {
      throw new ApiError(400, errors[0], errors);
    }

    // RETURNING gives back what is actually stored, rather than patching
    // the cached request user.
    const user = await setCompanyProfile(req.user.id, { companyName, tagline });
    res.json({ user: toPublicUser(user) });
  })
);

// A logo is a small image data URI; the app resizes it to 256px first.
const LOGO_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/;
const LOGO_MAX_LENGTH = 300000;

// PUT /api/auth/logo - set the receipt logo. Body: { logo } - a data URI,
// or null to remove it. A Pro feature: a Free account gets 402, the same
// status the order limit uses, so the app shows the upgrade screen.
router.put(
  '/logo',
  authenticate,
  requireOwner,
  asyncHandler(async (req, res) => {
    const logo = req.body?.logo ?? null;
    if (logo !== null) {
      if (!isPro(req.user)) {
        throw new ApiError(402, 'A custom receipt logo is a Pro feature.', { code: 'PRO_REQUIRED' });
      }
      if (typeof logo !== 'string' || !LOGO_RE.test(logo)) {
        throw new ApiError(400, 'logo must be a PNG, JPEG or WebP image.');
      }
      if (logo.length > LOGO_MAX_LENGTH) {
        throw new ApiError(400, 'That logo is too large. Choose a smaller image.');
      }
    }
    // Removing is always allowed, Pro or not.
    const user = await setLogo(req.user.id, logo);
    res.json({ user: toPublicUser(user) });
  })
);

export default router;
