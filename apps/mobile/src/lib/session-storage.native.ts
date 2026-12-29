import * as SecureStore from 'expo-secure-store';

const KEY = 'ayos.session';

/** Android and iOS: encrypted, because it holds the token that signs the person in. */
export const sessionStorage = {
  load: () => SecureStore.getItemAsync(KEY),
  save: (value: string) => SecureStore.setItemAsync(KEY, value),
  clear: () => SecureStore.deleteItemAsync(KEY),
};
