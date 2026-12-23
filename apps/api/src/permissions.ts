import type { MiddlewareHandler } from 'hono';

import type { AppEnv } from './app.ts';
import type { UserRole } from './domain.ts';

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
