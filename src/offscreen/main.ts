import type { AnalyzeResult, OffscreenRequest } from '../core/offscreen-protocol';
import { StreamError } from '../core/streaming/hls';
import { ext } from '../platform/browser';
import { analyzeManifest } from './analyze';
import { StreamAssembler } from './assembler';

/** Offscreen document: accepts work only from MediaGrab's own service worker. */
export function startOffscreen(): void {
  const assembler = new StreamAssembler();

  ext.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    const request = message as OffscreenRequest | null;
    if (request?.target !== 'offscreen' || sender.id !== ext.runtime.id || sender.tab) return false;
    switch (request.type) {
      case 'analyze':
        void analyzeManifest(request.url, request.protocol)
          .then((analysis): AnalyzeResult => ({ ok: true, analysis }))
          .catch((error: unknown): AnalyzeResult => ({
            ok: false,
            error: error instanceof Error ? error.message : 'Analysis failed.',
            code: error instanceof StreamError ? error.code : 'invalid',
            request: error instanceof StreamError ? error.request : null,
          }))
          .then(sendResponse);
        return true;
      case 'start':
        assembler.start(request);
        sendResponse({ ok: true });
        return false;
      case 'release':
        void assembler
          .release(request.jobId)
          .catch(() => undefined)
          .then(() => sendResponse({ ok: true }));
        return true;
      case 'status':
        sendResponse(assembler.status());
        return false;
      default:
        return false;
    }
  });
}
