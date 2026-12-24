// What the state code needs from the browser and the API, for the tests, which run in Node.
import { vi } from 'vitest';

/** A tab that tests can hide and show, and whose connection can come back. */
export function fakeTab() {
	const document = Object.assign(new EventTarget(), { hidden: false });
	const window = new EventTarget();
	vi.stubGlobal('document', document);
	vi.stubGlobal('window', window);
	return {
		setHidden(hidden: boolean) {
			document.hidden = hidden;
			document.dispatchEvent(new Event('visibilitychange'));
		},
		comeOnline: () => window.dispatchEvent(new Event('online'))
	};
}

type Answer = Response | Promise<Response> | (() => Response | Promise<Response>);

export const json = (body: unknown, status = 200) => Response.json(body, { status });
export const signedOut = () => json({ code: 'SIGNED_OUT', message: 'Sign in first.' }, 401);
export const forbidden = () =>
	json({ code: 'FORBIDDEN', message: 'You don’t have permission.' }, 403);
/** What fetch does when the API can't be reached. */
export const unreachable = () => Promise.reject(new TypeError('Failed to fetch'));

/** Stands in for the API. `answers` holds what each "METHOD /path" returns; tests change them. */
export function fakeApi(answers: Record<string, Answer>) {
	const calls: { route: string; body: unknown; init: RequestInit }[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init: RequestInit) => {
			const route = `${init.method} ${url}`;
			calls.push({ route, body: init.body && JSON.parse(init.body as string), init });
			const answer = answers[route];
			if (!answer) throw new Error(`The test has no answer for ${route}`);
			const response = await (typeof answer === 'function' ? answer() : answer);
			// Like a real fetch, which fails when it's aborted, even after the headers came in.
			init.signal?.throwIfAborted();
			return response.clone();
		})
	);
	return {
		answers,
		calls,
		count: (route: string) => calls.filter((call) => call.route === route).length
	};
}
