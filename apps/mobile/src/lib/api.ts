import { Platform } from 'react-native';

const API_URL = process.env.EXPO_PUBLIC_API_URL;
if (!API_URL) {
  console.warn('[api] EXPO_PUBLIC_API_URL is missing. Set it in .env.local; see .env.example.');
}

/** Phone connections can be slow; past this, something is wrong. */
const TIMEOUT_MS = 20_000;

/**
 * A request that failed. `code` is the API's, or OFFLINE, TIMEOUT or BAD_RESPONSE when there was
 * no answer from it. `message` can be shown to the user.
 */
export class ApiError extends Error {
  /** The HTTP status, or 0 without an answer. */
  readonly status: number;
  readonly code: string;
  /** With MERGED, the report that this one is part of now. */
  readonly mergedInto?: string;

  constructor(status: number, code: string, message: string, mergedInto?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.mergedInto = mergedInto;
  }
}

export type ApiOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Bytes are sent as they are: the API only takes JPEGs that way. Anything else is sent as JSON. */
  body?: unknown;
  /** Who's asking. Use session.request() rather than passing it yourself. */
  token?: string;
  timeoutMs?: number;
  /** Drops the request. */
  signal?: AbortSignal;
};

/**
 * Calls the API (apps/api) and returns its JSON, with the headers. A phone says who's signed in with
 * a token. Browsers (Expo web) use the API's sign-in cookie, because scripts can't read it.
 */
export async function call<T>(
  path: string,
  { method = 'GET', body, token, timeoutMs = TIMEOUT_MS, signal }: ApiOptions = {},
): Promise<{ data: T; headers: Headers }> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const jpeg = body instanceof Uint8Array;
  let response: Response;
  let text: string;
  try {
    response = await fetch(`${API_URL}${path}`, {
      method,
      // Phones keep cookies too. Left out, they can't clash with the token.
      credentials: Platform.OS === 'web' ? 'include' : 'omit',
      headers: {
        ...(body === undefined ? {} : { 'content-type': jpeg ? 'image/jpeg' : 'application/json' }),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: jpeg
        ? (body as Uint8Array<ArrayBuffer>)
        : body === undefined
          ? undefined
          : JSON.stringify(body),
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    });
    text = await response.text();
  } catch {
    if (timeout.aborted) {
      throw new ApiError(0, 'TIMEOUT', 'The server took too long to answer. Please try again.');
    }
    throw new ApiError(
      0,
      'OFFLINE',
      'Couldn’t reach the server. Check your internet connection and try again.',
    );
  }

  let data: unknown;
  try {
    // Changes without anything to say answer 204, with no body.
    data = text ? JSON.parse(text) : undefined;
  } catch {
    // A proxy's error page, or the sign-in page of a public Wi-Fi network.
    console.warn(
      `[api] ${method} ${path}: ${response.status}, not JSON. Is EXPO_PUBLIC_API_URL right?`,
    );
    throw new ApiError(
      response.status,
      'BAD_RESPONSE',
      'The server gave an unexpected answer. Please try again.',
    );
  }
  if (!response.ok) {
    const { code, message, mergedInto } = (data ?? {}) as Partial<ApiError>;
    throw new ApiError(
      response.status,
      code ?? 'UNKNOWN',
      message ?? 'Something went wrong. Please try again.',
      mergedInto,
    );
  }
  return { data: data as T, headers: response.headers };
}

/** Calls the API without an account, for what anyone may read. */
export async function api<T>(path: string, options?: ApiOptions): Promise<T> {
  return (await call<T>(path, options)).data;
}
