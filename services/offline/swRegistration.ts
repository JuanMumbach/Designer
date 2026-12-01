import { Platform } from 'react-native';

let registered = false;

export function registerServiceWorker(): void {
  if (registered) return;
  if (Platform.OS !== 'web') return;
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return;
  if (!('serviceWorker' in navigator)) return;

  registered = true;
  const register = () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/', updateViaCache: 'none' })
      .then((reg) => {
        if (navigator.onLine !== false) {
          void reg.update().catch(() => {});
        }
      })
      .catch(() => {});
  };

  if (document.readyState === 'complete') {
    register();
  } else {
    window.addEventListener('load', register, { once: true });
  }
}
