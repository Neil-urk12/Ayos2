import { loggable } from './errors.ts';

/*
 * Expo's push service, which hands notifications to Google (and Apple).
 * https://docs.expo.dev/push-notifications/sending-notifications/
 */

const API = 'https://exp.host/--/api/v2/push';
/** The jobs behind a slow request wait too, as with the photo check. */
const TIMEOUT_MS = 10_000;
/** The most Expo takes in one request. */
export const MAX_MESSAGES = 100;

export type PushMessage = {
  /** One phone's token. */
  to: string;
  title: string;
  body: string;
  data: { reportId: string };
  channelId: string;
  priority: 'high';
  /** Android replaces a notification it's showing with a newer one that has the same tag. */
  tag: string;
};

/** Whether Expo took a message or, later, whether Google did. */
export type PushResult = {
  status: 'ok' | 'error';
  /** For looking up what Google said. */
  id?: string;
  message?: string;
  details?: { error?: string };
};

/** Expo refused a whole request. Its own message is left out, because it can quote push tokens. */
class ExpoError extends Error {
  readonly status: number;

  constructor(status: number, code = 'no code') {
    super(`Expo answered ${status} (${code}).`);
    this.status = status;
  }

  /** It would say the same again. */
  get permanent() {
    return this.status >= 400 && this.status < 500 && this.status !== 429;
  }
}

async function post<Data>(path: string, body: unknown, accessToken: string | undefined) {
  const response = await fetch(`${API}/${path}`, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      ...(accessToken && { authorization: `Bearer ${accessToken}` }),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  type Answer = { data?: Data; errors?: { code?: string }[] };
  // An outage can answer with a web page.
  const answer = (await response.json().catch(() => ({}))) as Answer;
  if (!response.ok || !answer.data) throw new ExpoError(response.status, answer.errors?.[0]?.code);
  return answer.data;
}

/**
 * Sends up to 100 messages and returns what became of each, by its token. Throws if it's worth
 * trying again later.
 */
export async function sendPush(
  messages: PushMessage[],
  accessToken: string | undefined,
): Promise<[token: string, result: PushResult][]> {
  try {
    const results = await post<PushResult[]>('send', messages, accessToken);
    return messages.flatMap(({ to }, i) => (results[i] ? [[to, results[i]]] : []));
  } catch (error) {
    if (!(error instanceof ExpoError && error.permanent)) throw error;
    // One bad token fails everyone's, such as one from another app. Halving finds it.
    if (error.status === 400 && messages.length > 1) {
      const half = Math.ceil(messages.length / 2);
      return [
        ...(await sendPush(messages.slice(0, half), accessToken)),
        ...(await sendPush(messages.slice(half), accessToken)),
      ];
    }
    console.error(`[expo] ${messages.length} notifications weren’t sent:`, loggable(error));
    return [];
  }
}

/** What Google said about messages Expo took, by their ids. Ones it doesn't know yet are missing. */
export const getReceipts = (ids: string[], accessToken: string | undefined) =>
  post<Record<string, PushResult>>('getReceipts', { ids }, accessToken);
