import { PUBLIC_API_URL } from '$app/env/public';

/** A big list on a slow connection can take a while; past this, something is wrong. */
const TIMEOUT_MS = 20_000;

/**
 * A request that failed. `code` is the API's, or OFFLINE, TIMEOUT or BAD_RESPONSE when there was
 * no answer from it. `message` can be shown to staff.
 */
export class ApiError extends Error {
	/** The HTTP status, or 0 without an answer. */
	readonly status: number;
	readonly code: string;

	constructor(status: number, code: string, message: string) {
		super(message);
		this.name = 'ApiError';
		this.status = status;
		this.code = code;
	}
}

export interface ApiOptions {
	method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
	/** Sent as JSON. */
	body?: unknown;
	headers?: Record<string, string>;
	/** Gives up on the request, for when its answer is no longer wanted. */
	signal?: AbortSignal;
	timeoutMs?: number;
}

/**
 * Calls the API (apps/api) with the sign-in cookie and returns its JSON. State that needs staff
 * access should use staff.request instead, which also notices when the session has ended.
 */
export async function api<T>(
	path: string,
	{ method = 'GET', body, headers, signal, timeoutMs = TIMEOUT_MS }: ApiOptions = {}
): Promise<T> {
	const timeout = AbortSignal.timeout(timeoutMs);
	let response: Response;
	let text: string;
	try {
		response = await fetch(`${PUBLIC_API_URL}${path}`, {
			method,
			credentials: 'include',
			headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
			body: body === undefined ? undefined : JSON.stringify(body),
			signal: signal ? AbortSignal.any([signal, timeout]) : timeout
		});
		text = await response.text();
	} catch {
		if (timeout.aborted)
			throw new ApiError(0, 'TIMEOUT', 'The server took too long to answer. Please try again.');
		throw new ApiError(
			0,
			'OFFLINE',
			navigator.onLine === false
				? 'No internet connection. Check your connection and try again.'
				: 'Couldn’t reach the server. Check your connection and try again.'
		);
	}

	let data: unknown;
	try {
		data = JSON.parse(text);
	} catch {
		// A proxy's error page, or this dashboard's own page when PUBLIC_API_URL isn't set.
		console.warn(`[api] ${method} ${path}: ${response.status}, not JSON. Is PUBLIC_API_URL right?`);
		throw new ApiError(
			response.status,
			'BAD_RESPONSE',
			'The server gave an unexpected answer. Please try again.'
		);
	}
	if (!response.ok) {
		const { code, message } = (data ?? {}) as { code?: string; message?: string };
		throw new ApiError(
			response.status,
			code ?? 'UNKNOWN',
			message ?? 'Something went wrong. Please try again.'
		);
	}
	return data as T;
}
