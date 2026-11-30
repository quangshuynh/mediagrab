import * as z from 'zod';

// Extension pages and the service worker run under a Content Security Policy
// that forbids `eval`. Zod's optional JIT compiler uses `new Function`, so it
// is disabled before any schema is created.
z.config({ jitless: true });

export { z };
