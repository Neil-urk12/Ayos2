/**
 * A copy of `value` that is safe to log. Drizzle puts a failed query's parameters in its error
 * message, and those can be a live password reset token or a password hash.
 */
export function loggable(value: unknown): unknown {
  if (typeof value === 'string') return withoutParams(value);
  if (!(value instanceof Error)) return value;
  const safe = new Error(withoutParams(value.message));
  safe.name = value.name;
  // The stack starts with the message, so keep only the lines after it.
  const { stack = '', message } = value;
  const frames = stack.slice(stack.indexOf(message) + message.length);
  safe.stack = `${safe.name}: ${safe.message}${frames}`;
  if (value.cause !== undefined) safe.cause = loggable(value.cause);
  return safe;
}

const withoutParams = (message: string) => message.replace(/\nparams: [\s\S]*$/, '');
