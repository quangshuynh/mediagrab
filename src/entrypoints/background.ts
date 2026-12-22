import { defineBackground } from 'wxt/utils/define-background';
import { setupBackground } from '../background';

/** What a service worker's global object has and a page's, which the types describe, lacks. */
interface WorkerScope {
  addEventListener(type: 'install', listener: () => void): void;
  skipWaiting(): Promise<void>;
}

export default defineBackground(() => {
  // After an update, a MediaGrab page that the browser opens again from the last session keeps
  // the previous worker active. The new one would wait for that page to close, and no message
  // would be answered until then.
  const scope = self as unknown as WorkerScope;
  scope.addEventListener('install', () => void scope.skipWaiting());

  setupBackground();
});
