import {
  History,
  Library,
  ListChecks,
  NotebookPen,
  SlidersHorizontal,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { groupAssets } from '../core/media/assets';
import { countAssets, filterOptionsFromSettings } from '../core/media/filter';
import { cx } from '../ui/components';
import { useBackground, useSettings, useTheme } from '../ui/hooks';
import { Logo } from '../ui/Logo';
import { isActiveJob } from '../ui/media';
import { DownloadsView } from './DownloadsView';
import { HistoryView } from './HistoryView';
import { InventoryView } from './InventoryView';
import { LibraryView } from './LibraryView';
import { SettingsView } from './SettingsView';

export type ManagerView = 'library' | 'downloads' | 'history' | 'inventory' | 'settings';

const VIEWS: Array<{ id: ManagerView; label: string; icon: LucideIcon }> = [
  { id: 'library', label: 'Detected media', icon: Library },
  { id: 'downloads', label: 'Downloads', icon: ListChecks },
  { id: 'history', label: 'History', icon: History },
  { id: 'inventory', label: 'Media inventory', icon: NotebookPen },
  { id: 'settings', label: 'Settings', icon: SlidersHorizontal },
];

function viewFromHash(fallback: ManagerView): ManagerView {
  const hash = location.hash.replace('#', '');
  return VIEWS.some((view) => view.id === hash) ? (hash as ManagerView) : fallback;
}

export function ManagerApp({ initialView = 'library' }: { initialView?: ManagerView }) {
  const { settings, update, loaded } = useSettings();
  useTheme(settings.appearance.theme);
  const [view, setView] = useState<ManagerView>(() => viewFromHash(initialView));
  const background = useBackground({ tabId: null, downloads: true, library: true });

  useEffect(() => {
    const onHash = () => setView(viewFromHash(initialView));
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [initialView]);

  useEffect(() => {
    const label = VIEWS.find((entry) => entry.id === view)?.label ?? 'MediaGrab';
    document.title = `${label} · MediaGrab`;
  }, [view]);

  const activeDownloads = background.jobs.filter(isActiveJob).length;
  const { library } = background;
  const detected = useMemo(
    () => countAssets(groupAssets(library), filterOptionsFromSettings(settings)).all,
    [library, settings],
  );
  const counts: Partial<Record<ManagerView, number>> = {
    library: detected,
    downloads: activeDownloads,
  };

  return (
    <div className="flex min-h-screen flex-col bg-canvas text-sm text-ink md:flex-row">
      <nav
        aria-label="MediaGrab"
        className="shrink-0 border-b border-line bg-surface md:sticky md:top-0 md:h-screen md:w-56 md:border-r md:border-b-0"
      >
        <div className="flex items-center gap-2.5 px-4 py-4">
          <Logo className="size-7" />
          <span className="text-base font-semibold tracking-tight">MediaGrab</span>
        </div>
        <ul className="flex flex-wrap gap-1 px-2 pb-2 md:flex-col">
          {VIEWS.map((entry) => (
            <li key={entry.id}>
              <a
                href={`#${entry.id}`}
                aria-current={view === entry.id ? 'page' : undefined}
                className={cx(
                  'flex items-center gap-2.5 rounded-md px-3 py-2 whitespace-nowrap transition-colors',
                  view === entry.id
                    ? 'bg-sunken font-medium text-ink'
                    : 'text-muted hover:bg-raised hover:text-ink',
                )}
              >
                <entry.icon className="size-4" aria-hidden />
                <span className="flex-1">{entry.label}</span>
                {counts[entry.id] ? (
                  <span className="text-[12px] text-muted tabular">{counts[entry.id]}</span>
                ) : null}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <main className="min-w-0 flex-1">
        {!loaded ? null : view === 'library' ? (
          <LibraryView records={background.library} jobs={background.jobs} settings={settings} />
        ) : view === 'downloads' ? (
          <DownloadsView jobs={background.jobs} settings={settings} />
        ) : view === 'history' ? (
          <HistoryView jobs={background.jobs} settings={settings} />
        ) : view === 'inventory' ? (
          <InventoryView jobs={background.jobs} />
        ) : (
          <SettingsView settings={settings} update={update} />
        )}
      </main>
    </div>
  );
}

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3 border-b border-line bg-surface px-6 pt-6 pb-4">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {description ? (
          <p className="mt-1 max-w-[70ch] text-[13px] text-muted">{description}</p>
        ) : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}
