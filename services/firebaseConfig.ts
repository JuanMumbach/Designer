import AsyncStorage from '@react-native-async-storage/async-storage';
import { getApp, getApps, initializeApp } from 'firebase/app';
import * as firebaseAuth from 'firebase/auth';
import { Platform } from 'react-native';

const firebaseConfig = {
  apiKey: process.env.EXPO_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID,
  storageBucket: process.env.EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.EXPO_PUBLIC_FIREBASE_APP_ID,
};

export const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();

function createAuth(): firebaseAuth.Auth {
  if (Platform.OS === 'web') {
    return firebaseAuth.getAuth(app);
  }
  const authModule = firebaseAuth as unknown as {
    initializeAuth?: (
      firebaseApp: typeof app,
      deps?: { persistence?: unknown }
    ) => firebaseAuth.Auth;
    getReactNativePersistence?: (storage: unknown) => unknown;
  };
  if (authModule.initializeAuth && authModule.getReactNativePersistence) {
    try {
      return authModule.initializeAuth(app, {
        persistence: authModule.getReactNativePersistence(AsyncStorage),
      });
    } catch {
      return firebaseAuth.getAuth(app);
    }
  }
  return firebaseAuth.getAuth(app);
}

export const auth = createAuth();
