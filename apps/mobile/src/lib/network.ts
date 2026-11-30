/**
 * Whether the app can reach Firebase right now. Firestore queues writes made offline and only
 * keeps them in memory, so a report sent offline would be lost if the app closed before the
 * connection came back. Checking first lets the report form say "No connection" and keep the
 * draft instead.
 *
 * Any HTTP answer from the Firestore host counts as online (its root returns 404); only a
 * network failure or no answer within `timeoutMs` counts as offline. No native module needed,
 * so it works in Expo Go, dev builds, the APK and on the web.
 */
const PROBE_URL = 'https://firestore.googleapis.com/';

export async function isOnline(timeoutMs = 5000): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // no-cors: on the web an opaque answer is still an answer; native ignores it.
    await fetch(PROBE_URL, {
      method: 'HEAD',
      cache: 'no-store',
      mode: 'no-cors',
      signal: controller.signal,
    });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export const NO_CONNECTION_MESSAGE =
  'No connection. Your report is still here. Check your internet and tap Send again.';
