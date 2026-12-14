import { useAuth } from './auth/AuthContext';

// Who is signed in, as far as the app's menus are concerned. The OWNER
// registered the business: they manage products and prices, targets,
// branding and the team. A team MEMBER books orders, collects payments and
// walks their route inside the owner's business. The server enforces all of
// it (403 for a member); the app only hides what a member can't use.
//
// A user cached from before roles existed has none - they registered, so
// they are an owner.
export function useRole() {
  const { user } = useAuth();
  const isOwner = (user?.role ?? 'owner') === 'owner';
  return { isOwner, isMember: !isOwner };
}
