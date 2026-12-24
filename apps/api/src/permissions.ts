import type { MiddlewareHandler } from 'hono';

import type { AppEnv } from './app.ts';
import type { UserRole } from './domain.ts';
import { ApiError } from './http.ts';

/**
 * Who may call a route. These replace isResident(), isStaff() and isAdmin() in
 * firebase/firestore.rules. The role is read from the database on every request, so a change
 * applies straight away.
 */
function allow(roles?: readonly UserRole[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const user = c.get('user');
    if (!user) return c.json({ code: 'SIGNED_OUT', message: 'Sign in first.' }, 401);
    if (roles && !roles.includes(user.role)) {
      return c.json({ code: 'FORBIDDEN', message: 'You don’t have permission to do that.' }, 403);
    }
    await next();
  };
}

export const requireUser = allow();
export const requireStaff = allow(['staff', 'admin']);
export const requireAdmin = allow(['admin']);

/**
 * Refuses a request meant for someone else than who's signed in. Browser tabs share the cookie, so
 * after another person signs in from one tab, a change made in the other would be recorded under
 * their name. A page can prevent that by sending the id of who it thinks is signed in. The header
 * says nothing about who the caller is: that only comes from the session.
 */
export const sameUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  const expected = c.req.header('x-expected-user');
  const user = c.get('user');
  if (user && expected !== undefined && expected !== user.id) {
    throw new ApiError(
      409,
      'OTHER_USER',
      'Someone else signed in from this browser, so nothing was changed.',
    );
  }
  await next();
};
