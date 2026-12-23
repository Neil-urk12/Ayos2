// Changes what an account may do. This is how the first admin is made. It applies straight away;
// the person doesn't need to sign in again.
//
// Usage, from apps/api: pnpm set-role someone@lgu.gov.ph staff|admin|resident
import { eq } from 'drizzle-orm';

import { createDatabase } from '../src/db/client.ts';
import { user } from '../src/db/schema.ts';
import { userRoles } from '../src/domain.ts';
import { databaseEnv } from './env.ts';

const [email, value] = process.argv.slice(2);
const role = userRoles.find((r) => r === value);
if (!email || !role) {
  console.error(`Usage: pnpm set-role <email> <${userRoles.join('|')}>`);
  process.exit(1);
}

const updated = await createDatabase(databaseEnv())
  .update(user)
  .set({ role })
  // Better Auth stores emails in lower case.
  .where(eq(user.email, email.toLowerCase()))
  .returning({ id: user.id });
if (updated.length === 0) {
  console.error(`No account uses ${email}. They need to sign up first.`);
  process.exit(1);
}
console.log(`${email} is now ${role}.`);
