import { useCallback, useEffect, useRef, useState } from 'react';
import {
  UI_PORT_NAME,
  type BackgroundPushMessage,
  type LibraryEntry,
  type TabStateResponse,
} from '../core/api';
import type { DownloadJob } from '../core/download/types';
import type { UiRequest } from '../core/messages';
import { DEFAULT_SETTINGS, type Settings, type ThemePreference } from '../core/settings/settings';
import { ext, type Browser } from '../platform/browser';
import { loadSettings, onSettingsChanged, saveSettings } from '../platform/storage';

/** Sends a request to the service worker and unwraps `{ error }` responses. */
export async function request<T>(message: UiRequest): Promise<T> {
  const response = await ext.runtime.sendMessage<UiRequest, T | { error: string }>(message);
  if (response && typeof response === 'object' && 'error' in response) {
    throw new Error(response.error);
  }
  return response;
}

export interface BackgroundState {
  tabState: TabStateResponse | null;
  jobs: DownloadJob[];
  library: LibraryEntry[];
  connected: boolean;
}

/**
 * Live state from the service worker over a long-lived port. The port is
 * re-opened if the service worker restarts.
 */
export function useBackground(
  subscription: { tabId: number | null; downloads: boolean; library: boolean },
  enabled = true,
): BackgroundState {
  const [state, setState] = useState<BackgroundState>({
    tabState: null,
    jobs: [],
    library: [],
    connected: false,
  });
  const { tabId, downloads, library } = subscription;

  useEffect(() => {
    if (!enabled) return;
    let port: Browser.runtime.Port | null = null;
    let disposed = false;
    let retry: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      port = ext.runtime.connect({ name: UI_PORT_NAME });
      port.onMessage.addListener((message: BackgroundPushMessage) => {
        setState((current) => {
          switch (message.type) {
            case 'tab-state':
              return { ...current, tabState: message.state, connected: true };
            case 'downloads':
              return { ...current, jobs: message.jobs, connected: true };
            case 'library':
              return { ...current, library: message.records, connected: true };
          }
        });
      });
      port.onDisconnect.addListener(() => {
        setState((current) => ({ ...current, connected: false }));
        if (!disposed) retry = setTimeout(connect, 400);
      });
      port.postMessage({ type: 'subscribe', tabId, downloads, library });
    };
    connect();

    return () => {
      disposed = true;
      if (retry) clearTimeout(retry);
      port?.disconnect();
    };
  }, [enabled, tabId, downloads, library]);

  return state;
}

export function useSettings(): {
  settings: Settings;
  loaded: boolean;
  update: (next: Settings) => Promise<void>;
} {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let active = true;
    void loadSettings().then((value) => {
      if (!active) return;
      setSettings(value);
      setLoaded(true);
    });
    const unsubscribe = onSettingsChanged((value) => setSettings(value));
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);
  const update = useCallback(async (next: Settings) => {
    setSettings(next);
    await saveSettings(next);
  }, []);
  return { settings, loaded, update };
}

/** Applies the theme preference to <html data-theme>, following the OS when set to "system". */
export function useTheme(preference: ThemePreference): void {
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const resolved = preference === 'system' ? (media.matches ? 'dark' : 'light') : preference;
      document.documentElement.dataset.theme = resolved;
    };
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [preference]);
}

/** Copies text and reports success for a short confirmation. */
export function useCopy(): [string | null, (key: string, text: string) => void] {
  const [copied, setCopied] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copy = useCallback((key: string, text: string) => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(key);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(null), 1600);
    });
  }, []);
  return [copied, copy];
}

export function openManager(
  view: 'library' | 'downloads' | 'history' | 'inventory' | 'settings',
): void {
  void ext.tabs.create({ url: ext.runtime.getURL(`/manager.html#${view}`) });
}
