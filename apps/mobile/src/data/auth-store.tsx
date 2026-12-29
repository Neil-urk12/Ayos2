import { createContext, useContext, useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { AppState } from 'react-native';

import { getPushToken } from '../lib/notifications';
import { Session, type SessionState } from '../lib/session';
import { sessionStorage } from '../lib/session-storage';

/** Use session.request() for whatever the API wants an account for. */
export const session = new Session(sessionStorage);

const AuthContext = createContext<SessionState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const state = useSyncExternalStore(session.subscribe, session.getState);

  useEffect(() => {
    session.restore();
    // The session can end, or the account can become staff, while the app is in the background.
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') session.check();
    });
    return () => subscription.remove();
  }, []);

  // Status updates go to whoever is signed in on this phone. Guests have none.
  const userId = state.user?.id;
  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    // Stays true once it worked or was refused, so that nobody is asked for permission again.
    let started = false;
    const turnOn = () => {
      if (started) return;
      started = true;
      getPushToken()
        .then((token) => {
          if (!cancelled && token) return session.addPhone(token);
        })
        .catch((error) => {
          console.warn('[auth] Could not turn on notifications:', error);
          started = false;
        });
    };
    turnOn();
    // If that failed, say without a connection, it's tried again when the app comes to the front.
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') turnOn();
    });
    return () => {
      cancelled = true;
      subscription.remove();
    };
  }, [userId]);

  return <AuthContext.Provider value={state}>{children}</AuthContext.Provider>;
}

/** Who's signed in. To sign in or out, call `session`. */
export function useAuth() {
  const state = useContext(AuthContext);
  if (!state) throw new Error('useAuth must be used inside <AuthProvider>');
  return { ...state, signedIn: state.user !== null || state.isGuest };
}
