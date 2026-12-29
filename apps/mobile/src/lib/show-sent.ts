import { router } from 'expo-router';

/**
 * Opens a report that was just sent, over the tabs, so that Back doesn't return to the empty form.
 * `asWritten` is false if an earlier try had arrived already, without the person's latest changes.
 */
export function showSent({ id, asWritten = true }: { id: string; asWritten?: boolean }) {
  if (router.canDismiss()) router.dismissAll();
  router.push({ pathname: '/report/[id]', params: { id, sent: asWritten ? '1' : 'earlier' } });
}
