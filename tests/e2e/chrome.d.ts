import type { browser } from 'wxt/browser';

// Callbacks passed to page.evaluate()/worker.evaluate() run inside extension
// contexts, where the `chrome` global exists.
declare global {
  const chrome: typeof browser;
}

export {};
