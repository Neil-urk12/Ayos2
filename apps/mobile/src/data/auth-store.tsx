import { FirebaseError } from 'firebase/app';
import {
  createUserWithEmailAndPassword,
  deleteUser,
  onAuthStateChanged,
  sendPasswordResetEmail,
  signInAnonymously,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  updateProfile,
  type User,
} from 'firebase/auth';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

import { auth } from '../lib/firebase';
import { lguAccountError } from '../lib/firebase/auth-errors';
import {
  createUserProfile,
  getUserRole,
  watchUserProfile,
  type UserProfile,
} from '../lib/firebase/users';
import { registerForPushNotifications, unregisterPushToken } from '../lib/notifications';

export type SignUpInput = {
  fullName: string;
  email: string;
  lgu: string;
  password: string;
};

type AuthContextValue = {
  user: User | null;
  /**
   * Use this for route guards. Stays false for the whole sign-up, which ends signed
   * out, so the create-account screen stays in control of where the user goes next.
   */
  signedIn: boolean;
  /** True when browsing as a guest (Firebase anonymous sign-in); guests have no profile. */
  isGuest: boolean;
  /** The users/{uid} Firestore document; null while loading or if it doesn't exist. */
  profile: UserProfile | null;
  /** True once the profile request has answered for this user, even with no document or an error. */
  profileLoaded: boolean;
  /** True until Firebase has restored (or ruled out) a saved session. */
  initializing: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  signInAsGuest: () => Promise<void>;
  signUp: (input: SignUpInput) => Promise<void>;
  signOut: () => Promise<void>;
  resetPassword: (email: string) => Promise<void>;
  /** Why the app signed the user out on its own (a staff account), for the sign-in screen. */
  accessNotice: string | null;
  clearAccessNotice: () => void;
};

const AuthContext = createContext<AuthContextValue | null>(null);

const PROFILE_SAVE_TIMEOUT_MS = 15_000;
const PUSH_TOKEN_REMOVE_TIMEOUT_MS = 5_000;

/** Rejects with a FirebaseError-like 'deadline-exceeded' code if `promise` takes too long. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new FirebaseError('deadline-exceeded', 'Saving the profile timed out.')),
      ms,
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

type LguAccount = 'admin' | 'staff';

/** 'admin' or 'staff' for an LGU role on users/{uid}, else null (a road user). */
const lguRole = (role: string | null | undefined): LguAccount | null =>
  role === 'admin' ? 'admin' : role === 'staff' ? 'staff' : null;

/**
 * LGU staff and admins work on the web dashboard only; the mobile app is for road users. Same
 * test as the dashboard and isStaff() / isAdmin() in firebase/firestore.rules: role 'admin' on
 * users/{uid} is an admin; role 'staff' or the `staff` custom claim is staff. Null for a road user.
 */
async function lguAccountOf(user: User, forceRefresh: boolean): Promise<LguAccount | null> {
  const role = lguRole(await getUserRole(user.uid));
  if (role) return role;
  const token = await user.getIdTokenResult(forceRefresh).catch(() => null);
  return token?.claims.staff === true ? 'staff' : null;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  // Tagged with the uid it was loaded for, so a stale profile is never shown for another user.
  const [loadedProfile, setLoadedProfile] = useState<{
    uid: string;
    data: UserProfile | null;
  } | null>(null);
  const profileLoaded = user !== null && loadedProfile?.uid === user.uid;
  const profile = profileLoaded ? loadedProfile.data : null;
  const [initializing, setInitializing] = useState(true);
  const [signingUp, setSigningUp] = useState(false);
  // True while signIn checks the account isn't staff, so the route guard waits.
  const [checkingAccess, setCheckingAccess] = useState(false);
  const [accessNotice, setAccessNotice] = useState<string | null>(null);

  useEffect(
    () =>
      onAuthStateChanged(auth, (next) => {
        setUser(next);
        setInitializing(false);
      }),
    [],
  );

  useEffect(() => {
    // Guests have no users/{uid} document, so there's nothing to watch.
    if (!user || user.isAnonymous) return;
    const uid = user.uid;
    return watchUserProfile(
      uid,
      (data) => setLoadedProfile({ uid, data }),
      (error) => {
        console.warn('[auth] Could not load profile:', error.message);
        setLoadedProfile({ uid, data: null });
      },
    );
  }, [user]);

  // A staff session restored from before this check existed, or an account made staff later:
  // sign it out here too. signIn already checks new sign-ins.
  const profileAccount = lguRole(profile?.role);
  const staffProfile = profileAccount !== null;
  useEffect(() => {
    if (!user || user.isAnonymous || signingUp || checkingAccess) return;
    let cancelled = false;
    (profileAccount ? Promise.resolve(profileAccount) : lguAccountOf(user, false)).then(
      (account) => {
        if (cancelled || !account || auth.currentUser !== user) return;
        setAccessNotice(lguAccountError[account].message);
        firebaseSignOut(auth).catch(() => undefined);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [user, signingUp, checkingAccess, profileAccount]);

  // This phone's FCM token, saved on the signed-in user's profile so they get status updates.
  const pushToken = useRef<{ uid: string; token: string } | null>(null);
  const hasProfile = profile !== null;
  useEffect(() => {
    // Needs the users/{uid} document to exist, so wait for the profile. Guests have none, and
    // staff accounts are signed out (above), so they don't get resident notifications.
    if (!user || user.isAnonymous || signingUp || !hasProfile || staffProfile) return;
    const uid = user.uid;
    let cancelled = false;
    registerForPushNotifications(uid)
      .then((token) => {
        if (!cancelled && token) pushToken.current = { uid, token };
      })
      .catch((error) => console.warn('[auth] Could not turn on notifications:', error));
    return () => {
      cancelled = true;
    };
  }, [user, signingUp, hasProfile, staffProfile]);

  const value: AuthContextValue = {
    user,
    signedIn: user !== null && !signingUp && !checkingAccess,
    isGuest: user?.isAnonymous ?? false,
    profile,
    profileLoaded,
    initializing,
    signIn: async (email, password) => {
      setAccessNotice(null);
      setCheckingAccess(true);
      try {
        const { user: signedInUser } = await signInWithEmailAndPassword(
          auth,
          email.trim(),
          password,
        );
        // Force a token refresh so a staff claim granted since the last sign-in is seen.
        const account = await lguAccountOf(signedInUser, true);
        if (account) {
          await firebaseSignOut(auth).catch(() => undefined);
          const { code, message } = lguAccountError[account];
          throw new FirebaseError(code, message);
        }
      } finally {
        setCheckingAccess(false);
      }
    },
    signInAsGuest: async () => {
      await signInAnonymously(auth);
    },
    signUp: async ({ fullName, email, lgu, password }) => {
      setSigningUp(true);
      try {
        const { user: created } = await createUserWithEmailAndPassword(
          auth,
          email.trim(),
          password,
        );
        try {
          // setDoc only resolves once the server confirms the write. If the Firestore
          // database doesn't exist or the device is offline it never does, so give up
          // after a while and show an error instead of leaving the button spinning.
          await withTimeout(
            createUserProfile({
              uid: created.uid,
              fullName: fullName.trim(),
              email: created.email ?? email.trim(),
              lgu: lgu.trim(),
            }),
            PROFILE_SAVE_TIMEOUT_MS,
          );
          await updateProfile(created, { displayName: fullName.trim() });
        } catch (error) {
          // Don't leave an auth account without its users/{uid} document; let them retry.
          await deleteUser(created).catch(() => undefined);
          throw error;
        } finally {
          // Firebase signs new accounts in automatically. Sign out so the user lands on
          // the sign-in screen and logs in with the password they just chose.
          await firebaseSignOut(auth).catch(() => undefined);
        }
      } finally {
        setSigningUp(false);
      }
    },
    signOut: async () => {
      // Stop notifications to this phone first: once signed out, the profile can't be written.
      const saved = pushToken.current;
      pushToken.current = null;
      // Offline, the write never resolves (it waits for the server), so don't block on it.
      // shortcut: if it times out, the token stays on the profile and this phone keeps getting
      // that user's notifications; prune it server-side if that matters.
      if (saved) {
        await withTimeout(
          unregisterPushToken(saved.uid, saved.token),
          PUSH_TOKEN_REMOVE_TIMEOUT_MS,
        ).catch(() => undefined);
      }
      await firebaseSignOut(auth);
    },
    resetPassword: (email) => sendPasswordResetEmail(auth, email.trim()),
    accessNotice,
    clearAccessNotice: () => setAccessNotice(null),
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside <AuthProvider>');
  return context;
}
