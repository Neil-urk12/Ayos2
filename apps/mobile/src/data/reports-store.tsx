import { useNavigation } from 'expo-router';
import { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { Alert } from 'react-native';

import { ApiError } from '../lib/api';
import { useDevicePosition, type LatLng } from '../lib/location';
import { encodePhoto, encodeThumbnail } from '../lib/photos';
import { session } from './auth-store';
import { GUEST, ReportsFeed, type FeedState, type ReportView } from './reports-feed';

/** What people do with reports. Read what's in it with useFeed(). */
export const feed = new ReportsFeed({
  request: (path, options) => session.request(path, options),
  encodePhoto,
  encodeThumbnail,
  // Does nothing in a browser. The report's own screen says it too.
  onUploadFailed: (message) =>
    Alert.alert('Couldn’t add all your photos', `Your report was sent. ${message}`),
});

const PositionContext = createContext<LatLng | null>(null);

/** Keeps the reports up to date for whoever is signed in, and follows where the user is. */
export function ReportsProvider({ children }: { children: ReactNode }) {
  const position = useDevicePosition();

  useEffect(() => {
    const follow = () => {
      const { user, isGuest } = session.getState();
      feed.browse(user?.id ?? (isGuest ? GUEST : null));
    };
    follow();
    return session.subscribe(follow);
  }, []);

  return <PositionContext.Provider value={position}>{children}</PositionContext.Provider>;
}

/** The user's GPS position (null without permission or a fix yet), for "nearby" (FR-08). */
export const useUserPosition = () => useContext(PositionContext);

/** Part of the feed's state, as it is: `useFeed((state) => state.lists)`. Filter it after that. */
export function useFeed<Part>(pick: (state: FeedState) => Part): Part {
  return useSyncExternalStore(feed.subscribe, () => pick(feed.getState()));
}

/** One report with its photos, kept up to date while the component is on the screen. */
export function useReport(id: string): ReportView {
  const [view, setView] = useState<{ id: string } & ReportView>();
  useEffect(() => feed.watch(id, (next) => setView({ id, ...next })), [id]);
  return view?.id === id ? view : { report: null, error: null };
}

/**
 * Runs one change at a time, and keeps what to tell the person if it fails. If they've left the screen
 * by then, an alert with this title says it. That does nothing in a browser.
 */
export function useAction(failedTitle = 'Couldn’t save your answer') {
  const navigation = useNavigation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      console.warn('[reports] That didn’t work:', cause);
      const message =
        cause instanceof ApiError ? cause.message : 'Something went wrong. Please try again.';
      setError(message);
      // After a sign-out, the sign-in screen says it.
      if (session.getState().user && !navigation.isFocused()) Alert.alert(failedTitle, message);
    }
    setBusy(false);
  };
  return { busy, error, run };
}
