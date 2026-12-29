import AsyncStorage from '@react-native-async-storage/async-storage';

const KEY = 'ayos.session';

/** Web: only says who's signed in. The sign-in itself is a cookie that scripts can't read. */
export const sessionStorage = {
  load: () => AsyncStorage.getItem(KEY),
  save: (value: string) => AsyncStorage.setItem(KEY, value),
  clear: () => AsyncStorage.removeItem(KEY),
};
