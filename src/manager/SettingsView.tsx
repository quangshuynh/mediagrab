import { Download, RotateCcw, Trash2, Upload, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { renderTemplate, TEMPLATE_TOKENS, validateTemplate } from '../core/download/template';
import { AUDIO_FORMAT_PREFERENCES, VIDEO_QUALITY_PREFERENCES } from '../core/media/quality';
import { MEDIA_CATEGORIES } from '../core/media/types';
import {
  DEFAULT_SETTINGS,
  migrateSettings,
  parseDomainList,
  settingsFromImport,
  settingsToExport,
  type Settings,
} from '../core/settings/settings';
import { formatBytes } from '../core/util/format';
import { ext } from '../platform/browser';
import { clearHistory, clearInventory, listHistory, listInventory } from '../platform/db';
import {
  ALL_SITES_ORIGINS,
  hasNotificationsPermission,
  requestAllSitesAccess,
  requestNotificationsPermission,
  revokeNotificationsPermission,
  revokeOrigins,
  siteAccess,
  type SiteAccess,
} from '../platform/permissions';
import { COMMANDS, openShortcutSettings, readShortcuts, type Command } from '../platform/shortcuts';
import { CATEGORY_META } from '../ui/categories';
import { Button, buttonClass, cx, Notice, Select, Switch } from '../ui/components';
import { request } from '../ui/hooks';
import { PageHeader } from './App';

type Update = (next: Settings) => Promise<void>;

function Section({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      className="rounded-lg border border-line bg-surface px-5 py-4"
    >
      <h2 id={`${id}-title`} className="text-[15px] font-semibold">
        {title}
      </h2>
      {description ? (
        <p className="mt-0.5 max-w-[70ch] text-[13px] text-muted">{description}</p>
      ) : null}
      <div className="mt-2 divide-y divide-line">{children}</div>
    </section>
  );
}

function Row({
  label,
  description,
  children,
}: {
  label: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-2.5">
      <div className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{label}</span>
        {description ? (
          <span className="mt-0.5 block max-w-[60ch] text-[13px] text-muted">{description}</span>
        ) : null}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

/** A text input that saves when it loses focus or Enter is pressed. */
function CommitInput({
  value,
  onCommit,
  label,
  className,
  type = 'text',
  placeholder,
}: {
  value: string;
  onCommit: (value: string) => void;
  label: string;
  className?: string;
  type?: 'text' | 'number';
  placeholder?: string;
}) {
  const [draft, setDraft] = useState(value);
  const [saved, setSaved] = useState(value);
  if (value !== saved) {
    setSaved(value);
    setDraft(value);
  }
  return (
    <input
      aria-label={label}
      type={type}
      value={draft}
      placeholder={placeholder}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => draft !== value && onCommit(draft)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') (event.target as HTMLInputElement).blur();
      }}
      className={cx(
        'h-8 rounded-md border border-line-strong bg-surface px-2.5 text-[13px] transition-colors enabled:hover:border-faint',
        className,
      )}
    />
  );
}

function DomainList({
  value,
  onCommit,
  label,
}: {
  value: string[];
  onCommit: (value: string[]) => void;
  label: string;
}) {
  const joined = value.join('\n');
  const [draft, setDraft] = useState(joined);
  const [saved, setSaved] = useState(joined);
  const [invalid, setInvalid] = useState<string[]>([]);
  const messageId = useId();
  if (joined !== saved) {
    setSaved(joined);
    setDraft(joined);
  }
  const commit = () => {
    const list = parseDomainList(draft);
    // The field shows what applies, the message what does not.
    setDraft(list.domains.join('\n'));
    setInvalid(list.invalid);
    if (list.domains.join('\n') !== joined) onCommit(list.domains);
  };
  return (
    <div className="w-full sm:w-72">
      <textarea
        aria-label={label}
        aria-invalid={invalid.length > 0}
        aria-describedby={invalid.length > 0 ? messageId : undefined}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        placeholder="example.com"
        className="min-h-20 w-full rounded-md border border-line-strong bg-surface px-2.5 py-2 text-[13px] transition-colors enabled:hover:border-faint"
      />
      {invalid.length > 0 ? (
        <p id={messageId} role="alert" className="mt-1 break-words text-[13px] text-danger">
          Not added, because this is not a website: {invalid.join(', ')}
        </p>
      ) : null}
    </div>
  );
}

export function SettingsView({ settings, update }: { settings: Settings; update: Update }) {
  const save = (patch: (current: Settings) => Settings) =>
    void update(migrateSettings(patch(settings)));
  const detection = settings.detection;

  return (
    <div>
      <PageHeader
        title="Settings"
        description="Everything is stored on this device. MediaGrab has no account and sends nothing anywhere."
      />
      <div className="mx-auto max-w-4xl space-y-5 px-6 py-5">
        <Section
          id="detection"
          title="Detection"
          description="What MediaGrab looks for, and where."
        >
          <Switch
            label="Detect automatically on allowed sites"
            description="On sites you allowed, MediaGrab watches pages as you browse. Elsewhere it only scans when you click its button."
            checked={detection.autoDetect}
            onChange={(value) =>
              save((s) => ({ ...s, detection: { ...s.detection, autoDetect: value } }))
            }
          />
          <Switch
            label="Watch network requests"
            description="Finds media and stream manifests that players load in the background. Only response types and sizes are read; cookies and credentials never are."
            checked={detection.networkDetection}
            onChange={(value) =>
              save((s) => ({ ...s, detection: { ...s.detection, networkDetection: value } }))
            }
          />
          <Row label="Where to detect automatically">
            <Select
              label="Where to detect automatically"
              value={detection.scope}
              onChange={(value) =>
                save((s) => ({ ...s, detection: { ...s.detection, scope: value } }))
              }
              options={[
                { value: 'all-permitted', label: 'Every site I allowed' },
                { value: 'allowlist-only', label: 'Only the sites listed below' },
              ]}
            />
          </Row>
          <Row
            label="Sites to detect on"
            description="Used when detection is limited to listed sites. One domain per line; subdomains are included."
          >
            <DomainList
              label="Sites to detect on"
              value={detection.allowlist}
              onCommit={(value) =>
                save((s) => ({ ...s, detection: { ...s.detection, allowlist: value } }))
              }
            />
          </Row>
          <Row
            label="Never scan these sites"
            description="Excluded sites are not scanned at all, not even when you click the MediaGrab button."
          >
            <DomainList
              label="Never scan these sites"
              value={detection.blocklist}
              onCommit={(value) =>
                save((s) => ({ ...s, detection: { ...s.detection, blocklist: value } }))
              }
            />
          </Row>
          <Row label="Media types to list">
            <div className="-mx-1.5 -my-1 flex flex-wrap gap-y-1">
              {MEDIA_CATEGORIES.map((category) => (
                <label
                  key={category}
                  className="flex items-center gap-1.5 rounded-md px-1.5 py-1 text-[13px] transition-colors hover:bg-hover"
                >
                  <input
                    type="checkbox"
                    checked={detection.categories[category]}
                    onChange={(event) =>
                      save((s) => ({
                        ...s,
                        detection: {
                          ...s.detection,
                          categories: {
                            ...s.detection.categories,
                            [category]: event.target.checked,
                          },
                        },
                      }))
                    }
                  />
                  <span
                    className={cx('h-3 w-[3px] rounded-full', CATEGORY_META[category].lane)}
                    aria-hidden
                  />
                  {CATEGORY_META[category].plural}
                </label>
              ))}
            </div>
          </Row>
          <Row
            label="Smallest image to list"
            description="Icons and tracking pixels below this size are left out. Images of unknown size are always listed."
          >
            <div className="flex items-center gap-1.5 text-[13px] text-muted">
              <CommitInput
                type="number"
                label="Minimum image width in pixels"
                className="w-20"
                value={String(detection.minImageWidth)}
                onCommit={(value) =>
                  save((s) => ({
                    ...s,
                    detection: { ...s.detection, minImageWidth: Number(value) },
                  }))
                }
              />
              ×
              <CommitInput
                type="number"
                label="Minimum image height in pixels"
                className="w-20"
                value={String(detection.minImageHeight)}
                onCommit={(value) =>
                  save((s) => ({
                    ...s,
                    detection: { ...s.detection, minImageHeight: Number(value) },
                  }))
                }
              />
              px
            </div>
          </Row>
          <Row label="Smallest file to list" description="Applied only when the size is known.">
            <div className="flex items-center gap-1.5 text-[13px] text-muted">
              <CommitInput
                type="number"
                label="Minimum file size in kilobytes"
                className="w-24"
                value={String(detection.minFileSizeKb)}
                onCommit={(value) =>
                  save((s) => ({
                    ...s,
                    detection: { ...s.detection, minFileSizeKb: Number(value) },
                  }))
                }
              />
              KB
            </div>
          </Row>
          <Switch
            label="Show likely advertisements"
            description="Media from known ad networks or inside ad containers is hidden unless this is on."
            checked={detection.showLikelyAds}
            onChange={(value) =>
              save((s) => ({ ...s, detection: { ...s.detection, showLikelyAds: value } }))
            }
          />
        </Section>

        <DownloadSection settings={settings} save={save} />
        <QuickGrabSection settings={settings} save={save} />
        <SiteAccessSection />
        <PrivacySection settings={settings} save={save} />

        <Section id="appearance" title="Appearance">
          <Row label="Theme">
            <Select
              label="Theme"
              value={settings.appearance.theme}
              onChange={(value) => save((s) => ({ ...s, appearance: { theme: value } }))}
              options={[
                { value: 'system', label: 'Match the system' },
                { value: 'light', label: 'Light' },
                { value: 'dark', label: 'Dark' },
              ]}
            />
          </Row>
        </Section>

        <Section
          id="creator"
          title="Creator workflow"
          description="Defaults for the media inventory and the {project} filename token."
        >
          <Switch
            label="Add downloads to the media inventory"
            checked={settings.creator.addToInventory}
            onChange={(value) =>
              save((s) => ({ ...s, creator: { ...s.creator, addToInventory: value } }))
            }
          />
          <Row label="Current project">
            <CommitInput
              label="Current project"
              className="w-64"
              placeholder="No project"
              value={settings.creator.project}
              onCommit={(value) =>
                save((s) => ({ ...s, creator: { ...s.creator, project: value } }))
              }
            />
          </Row>
          <Row label="Tags for new items" description="Separate tags with commas.">
            <CommitInput
              label="Tags for new items"
              className="w-64"
              value={settings.creator.defaultTags.join(', ')}
              onCommit={(value) =>
                save((s) => ({ ...s, creator: { ...s.creator, defaultTags: value.split(',') } }))
              }
            />
          </Row>
        </Section>

        <Section
          id="companion"
          title="Local companion"
          description="An optional desktop helper for work browsers cannot do on their own."
        >
          <Row
            label="FFmpeg companion"
            description="Not installed. A future version may add an optional companion app for conversions a browser cannot do on its own, such as other codecs and trimming. Downloads never need it: MediaGrab joins streams into MP4 files itself when their formats allow it."
          >
            <span className="text-[13px] text-muted">Not available yet</span>
          </Row>
        </Section>

        <SettingsFileSection settings={settings} update={update} />

        <p className="pb-4 text-center text-[12px] text-faint">
          MediaGrab {ext.runtime.getManifest().version}. Free and open-source software under the MIT
          licence.
        </p>
      </div>
    </div>
  );
}

function DownloadSection({
  settings,
  save,
}: {
  settings: Settings;
  save: (patch: (current: Settings) => Settings) => void;
}) {
  const downloads = settings.downloads;
  const [template, setTemplate] = useState(downloads.filenameTemplate);
  const [savedTemplate, setSavedTemplate] = useState(downloads.filenameTemplate);
  if (downloads.filenameTemplate !== savedTemplate) {
    setSavedTemplate(downloads.filenameTemplate);
    setTemplate(downloads.filenameTemplate);
  }
  const validation = validateTemplate(template);
  const preview = useMemo(() => {
    if (!validation.valid) return null;
    const path = renderTemplate(template, {
      title: 'Big Buck Bunny',
      name: 'bbb_sunflower_1080p',
      extension: 'mp4',
      domain: 'example.com',
      mediaDomain: 'cdn.example.com',
      category: 'video',
      width: 1920,
      height: 1080,
      quality: '1080p',
      duration: 596,
      date: new Date(),
      project: settings.creator.project || null,
      pageTitle: 'Watch Big Buck Bunny',
    });
    return downloads.subdirectory ? `${downloads.subdirectory}/${path}` : path;
  }, [template, validation.valid, downloads.subdirectory, settings.creator.project]);

  return (
    <Section id="downloads" title="Downloads and file names">
      <div className="py-2.5">
        <label className="block text-sm font-medium" htmlFor="filename-template">
          File name template
        </label>
        <p className="mt-0.5 text-[13px] text-muted">
          Use slashes for folders. Tokens: {TEMPLATE_TOKENS.map((token) => `{${token}}`).join(' ')}.
          Missing values are left out.
        </p>
        <input
          id="filename-template"
          value={template}
          onChange={(event) => setTemplate(event.target.value)}
          onBlur={() =>
            validation.valid &&
            template !== downloads.filenameTemplate &&
            save((s) => ({ ...s, downloads: { ...s.downloads, filenameTemplate: template } }))
          }
          className={cx(
            'mt-2 h-8 w-full rounded-md border bg-surface px-2.5 text-[13px] transition-colors',
            validation.valid ? 'border-line-strong enabled:hover:border-faint' : 'border-danger',
          )}
        />
        <p className={cx('mt-1.5 text-[12px]', validation.valid ? 'text-muted' : 'text-danger')}>
          {validation.valid
            ? `Example: Downloads/${preview ?? ''}`
            : validation.unknownTokens.length > 0
              ? `Unknown token: ${validation.unknownTokens.map((token) => `{${token}}`).join(', ')}`
              : 'The template cannot be empty.'}
        </p>
      </div>
      <Row
        label="Folder inside your downloads folder"
        description="Leave empty to save directly into the downloads folder."
      >
        <CommitInput
          label="Folder inside your downloads folder"
          className="w-56"
          value={downloads.subdirectory}
          onCommit={(value) =>
            save((s) => ({ ...s, downloads: { ...s.downloads, subdirectory: value } }))
          }
        />
      </Row>
      <Switch
        label="Ask where to save each file"
        checked={downloads.saveAs}
        onChange={(value) => save((s) => ({ ...s, downloads: { ...s.downloads, saveAs: value } }))}
      />
      <Row label="Downloads at the same time">
        <Select
          label="Downloads at the same time"
          value={String(downloads.maxConcurrent) as `${number}`}
          onChange={(value) =>
            save((s) => ({ ...s, downloads: { ...s.downloads, maxConcurrent: Number(value) } }))
          }
          options={['1', '2', '3', '4', '5', '6'].map((value) => ({
            value: value as `${number}`,
            label: value,
          }))}
        />
      </Row>
      <Row
        label="Automatic retries"
        description="Retries after network errors. Refused or unauthorised downloads are never retried."
      >
        <Select
          label="Automatic retries"
          value={String(downloads.maxRetries) as `${number}`}
          onChange={(value) =>
            save((s) => ({ ...s, downloads: { ...s.downloads, maxRetries: Number(value) } }))
          }
          options={['0', '1', '2', '3', '4', '5'].map((value) => ({
            value: value as `${number}`,
            label: value === '0' ? 'Off' : value,
          }))}
        />
      </Row>
      <Row
        label="Preferred stream quality"
        description="Used to preselect the quality of HLS and DASH streams."
      >
        <Select
          label="Preferred stream quality"
          value={downloads.preferredVideoQuality}
          onChange={(value) =>
            save((s) => ({ ...s, downloads: { ...s.downloads, preferredVideoQuality: value } }))
          }
          options={VIDEO_QUALITY_PREFERENCES.map((value) => ({
            value,
            label:
              value === 'highest'
                ? 'Highest available'
                : value === 'lowest'
                  ? 'Lowest available'
                  : `Up to ${value}`,
          }))}
        />
      </Row>
      <Row
        label="Preferred audio format"
        description="Chooses between audio tracks a stream offers. MediaGrab does not convert files."
      >
        <Select
          label="Preferred audio format"
          value={downloads.preferredAudioFormat}
          onChange={(value) =>
            save((s) => ({ ...s, downloads: { ...s.downloads, preferredAudioFormat: value } }))
          }
          options={AUDIO_FORMAT_PREFERENCES.map((value) => ({
            value,
            label:
              value === 'original'
                ? 'Whatever the stream offers'
                : value === 'm4a'
                  ? 'AAC (M4A)'
                  : value === 'opus'
                    ? 'Opus'
                    : 'MP3',
          }))}
        />
      </Row>
      <NotificationSwitch settings={settings} save={save} />
    </Section>
  );
}

function NotificationSwitch({
  settings,
  save,
}: {
  settings: Settings;
  save: (patch: (current: Settings) => Settings) => void;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <>
      <Switch
        label="Notify me when a download finishes"
        description="Needs the browser's notification permission, which MediaGrab asks for only when you turn this on."
        checked={settings.downloads.notifyOnComplete}
        onChange={(value) => {
          setProblem(null);
          if (!value) {
            save((s) => ({ ...s, downloads: { ...s.downloads, notifyOnComplete: false } }));
            void revokeNotificationsPermission();
            return;
          }
          void (async () => {
            const granted =
              (await hasNotificationsPermission()) || (await requestNotificationsPermission());
            if (granted)
              save((s) => ({ ...s, downloads: { ...s.downloads, notifyOnComplete: true } }));
            else setProblem('Notifications were not allowed, so this stays off.');
          })();
        }}
      />
      {problem ? (
        <p role="alert" className="pb-2 text-[12px] text-danger">
          {problem}
        </p>
      ) : null}
    </>
  );
}

const SHORTCUT_ROWS: Array<{ command: Command; label: string; description?: string }> = [
  {
    command: COMMANDS.scan,
    label: 'Open MediaGrab and scan the page',
    description: 'The browser calls it "Activate the extension".',
  },
  { command: COMMANDS.downloads, label: 'Open the download manager' },
];

function QuickGrabSection({
  settings,
  save,
}: {
  settings: Settings;
  save: (patch: (current: Settings) => Settings) => void;
}) {
  const [shortcuts, setShortcuts] = useState<Record<Command, string> | null>(null);
  useEffect(() => {
    // Again whenever the user comes back: they are changed on a page of the browser.
    const load = () => void readShortcuts().then(setShortcuts);
    load();
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, []);
  return (
    <Section
      id="quick-grab"
      title="Quick Grab"
      description="Save media without opening MediaGrab first."
    >
      <Switch
        label={'Show "Save with MediaGrab" in the browser\'s menu'}
        description="Right-click a video, a sound, a picture or a link to a media file to download it right away. Some players show a menu of their own instead: use the MediaGrab button there."
        checked={settings.quickGrab.contextMenu}
        onChange={(value) => save((s) => ({ ...s, quickGrab: { contextMenu: value } }))}
      />
      {SHORTCUT_ROWS.map(({ command, label, description }) => (
        <Row key={command} label={label} description={description}>
          {shortcuts?.[command] ? (
            <kbd className="rounded border border-line-strong bg-raised px-1.5 py-0.5 font-sans text-[12px]">
              {shortcuts[command]}
            </kbd>
          ) : (
            <span className="text-[13px] text-muted">{shortcuts ? 'Not set' : ''}</span>
          )}
        </Row>
      ))}
      <Row
        label="Keyboard shortcuts"
        description="The browser manages them. It leaves one empty when something else already uses its keys."
      >
        <Button onClick={() => void openShortcutSettings()}>Change shortcuts</Button>
      </Row>
    </Section>
  );
}

function SiteAccessSection() {
  const [access, setAccess] = useState<SiteAccess | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    // The browser's answer, wherever it was given: here, in the popup or on its extensions page.
    const load = () => void siteAccess().then(setAccess);
    load();
    ext.permissions.onAdded.addListener(load);
    ext.permissions.onRemoved.addListener(load);
    return () => {
      ext.permissions.onAdded.removeListener(load);
      ext.permissions.onRemoved.removeListener(load);
    };
  }, []);
  const allSites = access?.allSites ?? false;
  const sites = access?.sites ?? [];
  return (
    <Section
      id="site-access"
      title="Site access"
      description="MediaGrab installs without access to any website. Clicking its button lets it read the current page once. Allow a site, or all websites, to detect media there automatically."
    >
      <Switch
        label="Allow access to all websites"
        description={
          allSites
            ? 'MediaGrab can detect media on every website you open, except sites excluded under Detection. Reload pages that were already open. Turn this off to remove the access.'
            : 'Detect media on every website without allowing sites one by one. The browser asks you to confirm.'
        }
        checked={allSites}
        disabled={access == null}
        onChange={(value) => {
          setProblem(null);
          if (!value) {
            void revokeOrigins(ALL_SITES_ORIGINS);
            return;
          }
          void requestAllSitesAccess().then((granted) => {
            if (!granted) setProblem('Access to all websites was not allowed, so this stays off.');
          });
        }}
      />
      {problem ? (
        <p role="alert" className="pb-2 text-[12px] text-danger">
          {problem}
        </p>
      ) : null}
      <div className="py-2.5">
        <span className="block text-sm font-medium">Allowed sites</span>
        {sites.length === 0 ? (
          <p className="mt-1 text-[13px] text-muted">
            No individual sites. Use "Detect automatically here" in the popup to add one.
          </p>
        ) : (
          <>
            {allSites ? (
              <p className="mt-1 text-[13px] text-muted">
                Turning off access to all websites removes these too.
              </p>
            ) : null}
            <ul className="mt-2 divide-y divide-line rounded-md border border-line">
              {sites.map(({ site, origins }) => (
                <li key={site} className="flex items-center justify-between gap-3 px-3 py-1.5">
                  <span className="truncate text-[13px]">{site}</span>
                  <Button
                    variant="ghost"
                    className="h-7"
                    aria-label={`Remove ${site}`}
                    onClick={() => void revokeOrigins(origins)}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </Section>
  );
}

/** Asks once more before something is deleted, then says how it went. */
function ConfirmButton({
  label,
  icon = Trash2,
  text = 'Clear',
  confirmLabel,
  onConfirm,
}: {
  /** What the button does, in full. */
  label: string;
  icon?: LucideIcon;
  text?: string;
  confirmLabel: string;
  onConfirm: () => Promise<unknown>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<'done' | 'failed' | null>(null);
  const confirm = () => {
    setConfirming(false);
    onConfirm().then(
      () => setResult('done'),
      () => setResult('failed'),
    );
  };
  return (
    <span className="flex items-center gap-1.5">
      {result ? (
        <span
          role="status"
          className={cx('px-1.5 text-[13px]', result === 'done' ? 'text-success' : 'text-danger')}
        >
          {result === 'done' ? 'Done' : 'That did not work. Try again.'}
        </span>
      ) : null}
      {confirming ? (
        <>
          <Button variant="danger" icon={icon} onClick={confirm}>
            {confirmLabel}
          </Button>
          <Button variant="ghost" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
        </>
      ) : (
        <Button
          icon={icon}
          aria-label={label}
          onClick={() => {
            setResult(null);
            setConfirming(true);
          }}
        >
          {text}
        </Button>
      )}
    </span>
  );
}

function PrivacySection({
  settings,
  save,
}: {
  settings: Settings;
  save: (patch: (current: Settings) => Settings) => void;
}) {
  const [usage, setUsage] = useState<{
    storage: number | null;
    session: number | null;
    history: number;
    inventory: number;
  } | null>(null);
  const [cleared, setCleared] = useState(0);
  useEffect(() => {
    void (async () => {
      const [estimate, session, history, inventory] = await Promise.all([
        navigator.storage?.estimate?.().catch(() => null),
        ext.storage.session.getBytesInUse(null).catch(() => null),
        listHistory(100_000).catch(() => []),
        listInventory(100_000).catch(() => []),
      ]);
      setUsage({
        storage: estimate?.usage ?? null,
        session,
        history: history.length,
        inventory: inventory.length,
      });
    })();
  }, [cleared]);
  /** Clears something, then measures again what is stored. */
  const clearing = (clear: () => Promise<unknown>) => () =>
    clear().finally(() => setCleared((count) => count + 1));
  const privacy = settings.privacy;
  return (
    <Section id="privacy" title="Privacy and stored data">
      <Row label="Keep download history for">
        <Select
          label="Keep download history for"
          value={String(privacy.historyRetentionDays) as `${number}`}
          onChange={(value) =>
            save((s) => ({ ...s, privacy: { ...s.privacy, historyRetentionDays: Number(value) } }))
          }
          options={
            [
              { value: '0', label: "Don't keep history" },
              { value: '7', label: '7 days' },
              { value: '30', label: '30 days' },
              { value: '90', label: '90 days' },
              { value: '365', label: 'One year' },
              { value: '3650', label: 'Ten years' },
            ] as Array<{ value: `${number}`; label: string }>
          }
        />
      </Row>
      <Row
        label="Forget detected media after"
        description="Media that was last seen this long ago is forgotten. Closing its tab always clears it."
      >
        <Select
          label="Forget detected media after"
          value={String(privacy.mediaRetentionMinutes) as `${number}`}
          onChange={(value) =>
            save((s) => ({ ...s, privacy: { ...s.privacy, mediaRetentionMinutes: Number(value) } }))
          }
          options={
            [
              { value: '15', label: '15 minutes' },
              { value: '60', label: 'One hour' },
              { value: '120', label: 'Two hours' },
              { value: '480', label: 'Eight hours' },
              { value: '1440', label: 'One day' },
            ] as Array<{ value: `${number}`; label: string }>
          }
        />
      </Row>
      <Switch
        label="Keep media of earlier pages"
        description="Media stays listed when its tab shows another page, until you close the tab. It is kept in memory only, and never for private windows. Turn this off to forget it as soon as you leave a page."
        checked={privacy.keepEarlierMedia}
        onChange={(value) =>
          save((s) => ({ ...s, privacy: { ...s.privacy, keepEarlierMedia: value } }))
        }
      />
      <Switch
        label="Work in private windows"
        description="Also requires allowing MediaGrab in private windows on the browser's extension page. Downloads from private windows are not recorded anywhere, but the browser requests them with the cookies of your ordinary windows."
        checked={privacy.allowIncognito}
        onChange={(value) =>
          save((s) => ({ ...s, privacy: { ...s.privacy, allowIncognito: value } }))
        }
      />
      <Switch
        label="Show thumbnails"
        description="Thumbnails are loaded from the website when you open MediaGrab. Turn this off to load nothing until you preview or download."
        checked={privacy.loadThumbnails}
        onChange={(value) =>
          save((s) => ({ ...s, privacy: { ...s.privacy, loadThumbnails: value } }))
        }
      />
      <Row
        label="Stored on this device"
        description={
          usage
            ? `${usage.history} history ${usage.history === 1 ? 'entry' : 'entries'}, ${usage.inventory} inventory ${usage.inventory === 1 ? 'item' : 'items'}, ${formatBytes(usage.session)} of detected media in memory, ${formatBytes(usage.storage)} on disk.`
            : 'Measuring…'
        }
      >
        <span />
      </Row>
      <Row label="Detected media" description="Forget everything detected in open tabs.">
        <ConfirmButton
          label="Clear detected media"
          confirmLabel="Forget detected media"
          onConfirm={clearing(() => request({ type: 'records/clear-all' }))}
        />
      </Row>
      <Row label="Download history">
        <ConfirmButton
          label="Clear download history"
          confirmLabel="Delete all history"
          onConfirm={clearing(clearHistory)}
        />
      </Row>
      <Row
        label="Media inventory"
        description="Your attribution notes and tags are deleted too. Downloaded files stay on disk."
      >
        <ConfirmButton
          label="Clear media inventory"
          confirmLabel="Delete the inventory"
          onConfirm={clearing(clearInventory)}
        />
      </Row>
      <Row
        label="Everything"
        description="Clears detected media, the download list, history and the inventory. Settings are kept."
      >
        <ConfirmButton
          label="Clear all data"
          text="Clear all data"
          confirmLabel="Delete all data"
          onConfirm={clearing(async () => {
            await request({ type: 'records/clear-all' });
            await request({ type: 'download/clear-finished' });
            await clearHistory();
            await clearInventory();
          })}
        />
      </Row>
    </Section>
  );
}

function SettingsFileSection({ settings, update }: { settings: Settings; update: Update }) {
  const [message, setMessage] = useState<{ tone: 'info' | 'danger'; text: string } | null>(null);
  return (
    <Section
      id="settings-file"
      title="Settings file"
      description="The file holds what you chose on this page, including the sites you listed, your project and your tags. It contains no history and no detected media."
    >
      <div className="py-3">
        <div className="flex flex-wrap gap-2">
          <Button
            icon={Download}
            onClick={() => {
              const url = URL.createObjectURL(
                new Blob([settingsToExport(settings)], { type: 'application/json' }),
              );
              const link = document.createElement('a');
              link.href = url;
              link.download = 'mediagrab-settings.json';
              link.click();
              setTimeout(() => URL.revokeObjectURL(url), 10_000);
            }}
          >
            Export settings
          </Button>
          <label className={cx(buttonClass(), 'cursor-pointer')}>
            <Upload className="size-4" aria-hidden />
            Import settings
            <input
              type="file"
              accept="application/json,.json"
              className="sr-only"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (!file) return;
                if (file.size > 512 * 1024) {
                  setMessage({
                    tone: 'danger',
                    text: 'The file is too large to be a MediaGrab settings file.',
                  });
                  return;
                }
                void file.text().then(async (text) => {
                  const result = settingsFromImport(text);
                  if (!result.ok) {
                    setMessage({ tone: 'danger', text: result.error });
                    return;
                  }
                  await update(result.settings);
                  setMessage({
                    tone: 'info',
                    text: 'Settings imported. Invalid values were replaced with defaults.',
                  });
                });
              }}
            />
          </label>
          <ConfirmButton
            label="Reset to defaults"
            text="Reset to defaults"
            icon={RotateCcw}
            confirmLabel="Reset all settings"
            onConfirm={() => update(DEFAULT_SETTINGS)}
          />
        </div>
        <p className="mt-2 text-[13px] text-muted">
          Resetting also empties the lists of sites, so sites you excluded can be scanned again.
        </p>
      </div>
      {message ? (
        <div className="pb-3">
          <Notice tone={message.tone} live>
            {message.text}
          </Notice>
        </div>
      ) : null}
    </Section>
  );
}
