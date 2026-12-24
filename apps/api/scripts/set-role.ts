// Changes what an account may do. This is how the first admin is made. It applies straight away;
// the person doesn't need to sign in again.
//
// Usage, from apps/api: pnpm set-role someone@lgu.gov.ph staff|admin|resident [--yes]
import { createInterface } from 'node:readline/promises';

import { eq } from 'drizzle-orm';

import { createDatabase } from '../src/db/client.ts';
import { user } from '../src/db/schema.ts';
import { userRoles } from '../src/domain.ts';
import { databaseEnv } from './env.ts';

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const args = process.argv.slice(2);
const [email, value] = args.filter((arg) => arg !== '--yes');
const role = userRoles.find((r) => r === value);
if (!email || !role) fail(`Usage: pnpm set-role <email> <${userRoles.join('|')}> [--yes]`);

const db = createDatabase(databaseEnv());
// Better Auth stores emails in lower case.
const [account] = await db.select().from(user).where(eq(user.email, email.toLowerCase()));
if (!account) fail(`No account uses ${email}. They need to sign up first.`);

// People choose these themselves. Without this, a name with terminal codes in it could rewrite the
// lines below, and hide that the email isn't verified.
const plain = (text: string) => text.replace(/[\p{Cc}\p{Bidi_Control}]/gu, '?');

// Anyone can sign up with an address that isn't theirs, so whoever runs this has to check.
console.log(`Name:       ${plain(account.name)}
Email:      ${plain(account.email)} (${account.emailVerified ? 'verified' : 'NOT verified'})
City:       ${plain(account.lgu)}
Signed up:  ${account.createdAt.toLocaleString()}
Role:       ${account.role} -> ${role}`);

if (!args.includes('--yes')) {
  if (!process.stdin.isTTY) fail('Not changed. Add --yes to confirm without being asked.');
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await prompt.question('Have you checked this account is really theirs? (y/N) ');
  prompt.close();
  if (!/^y(es)?$/i.test(answer.trim())) fail('Not changed.');
}

await db.update(user).set({ role }).where(eq(user.id, account.id));
console.log(`${account.email} is now ${role}.`);
