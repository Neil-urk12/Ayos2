import { HTTPException } from 'hono/http-exception';
import { validator } from 'hono/validator';
import type { z } from 'zod';

type ErrorStatus = 400 | 401 | 403 | 404 | 409 | 413;

/** An answer the caller should act on: `code` is for the app, `message` can be shown to people. */
export class ApiError extends HTTPException {
  readonly code: string;
  readonly details: object;

  constructor(status: ErrorStatus, code: string, message: string, details: object = {}) {
    super(status, { message });
    this.code = code;
    this.details = details;
  }
}

/** Checks a JSON body. Fields the schema doesn't know are refused if it's a strictObject. */
export const jsonBody = <Schema extends z.ZodType>(schema: Schema) =>
  validator('json', (value): z.output<Schema> => {
    const result = schema.safeParse(value);
    if (result.success) return result.data;
    const [issue] = result.error.issues;
    throw new ApiError(400, 'INVALID', issue.message, { field: issue.path.join('.') });
  });
