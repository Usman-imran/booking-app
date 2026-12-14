import asyncHandler from '../utils/asyncHandler.js';
import ApiError from '../utils/ApiError.js';
import { verifyAuthToken } from '../utils/jwt.js';
import { findUserById, isOwner, workspaceOf } from '../models/user.js';

// Verifies the Bearer token and re-checks the user's current active status
// on every request, so a deactivated user loses access immediately rather
// than staying valid until the token expires. A team member is also locked
// out when the owner whose workspace they work in is deactivated.
//
// Sets, for every route behind it:
//   req.user     - the signed-in account (with the workspace's plan)
//   req.ownerId  - the workspace every business query is scoped by
//   req.isOwner  - whether this account owns that workspace
const authenticate = asyncHandler(async (req, res, next) => {
  const [scheme, token] = (req.headers.authorization || '').split(' ');

  if (scheme !== 'Bearer' || !token) {
    throw new ApiError(401, 'Authentication required.');
  }

  let payload;
  try {
    payload = verifyAuthToken(token);
  } catch {
    throw new ApiError(401, 'Invalid or expired token.');
  }

  let user;
  try {
    user = await findUserById(payload.sub);
  } catch {
    throw new ApiError(401, 'Invalid or expired token.');
  }

  if (!user || !user.is_active || !user.workspace_active) {
    throw new ApiError(401, 'Invalid or expired token.');
  }

  req.user = user;
  req.ownerId = workspaceOf(user);
  req.isOwner = isOwner(user);
  next();
});

// For routes that change how the workspace itself is run - products and
// prices, targets, branding, the team. A team member books orders, records
// payments and walks routes; the owner sets everything those depend on.
export function requireOwner(req, res, next) {
  if (!req.isOwner) {
    next(new ApiError(403, 'Only the account owner can do this.', { code: 'OWNER_ONLY' }));
    return;
  }
  next();
}

export default authenticate;
