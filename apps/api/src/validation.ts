import { z } from 'zod';

/** A short, required line of text, such as a name or a street. */
export const requiredLine = (label: string) =>
  z
    .string(`Enter your ${label}.`)
    .trim()
    .min(1, `Enter your ${label}.`)
    .max(100, `Use at most 100 characters for your ${label}.`)
    // Line breaks and terminal codes could disguise an account wherever these are printed.
    .regex(/^\P{Cc}*$/u, `Remove line breaks and control characters from your ${label}.`);
