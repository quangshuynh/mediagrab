import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import { startDetector } from '../content/detector';

/**
 * Media detector content script. Not listed in the manifest: it is registered
 * at runtime for sites the user allowed, or injected into the active tab when
 * the popup opens.
 */
export default defineUnlistedScript(() => {
  startDetector();
});
