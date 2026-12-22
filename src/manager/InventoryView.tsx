import { FileDown, NotebookPen, Pencil, Search, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { DownloadJob } from '../core/download/types';
import { inventoryToCsv, inventoryToJson, inventoryToMarkdown } from '../core/inventory/export';
import type { InventoryItem } from '../core/inventory/types';
import { safeExternalUrl } from '../core/security/url';
import { cleanText } from '../core/util/text';
import { deleteInventoryItems, listInventory, putInventoryItem } from '../platform/db';
import { CATEGORY_META } from '../ui/categories';
import { Button, cx, EmptyState, IconButton, Notice, Select, Sheet } from '../ui/components';
import { PageHeader } from './App';

type ExportFormat = 'csv' | 'json' | 'md';

function saveFile(contents: string, filename: string, type: string): void {
  const url = URL.createObjectURL(new Blob([contents], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function InventoryView({ jobs }: { jobs: DownloadJob[] }) {
  const [items, setItems] = useState<InventoryItem[] | null>(null);
  const [query, setQuery] = useState('');
  const [project, setProject] = useState('all');
  const [editing, setEditing] = useState<InventoryItem | null>(null);
  const completed = jobs.filter((job) => job.state === 'completed').length;

  const load = useCallback(() => {
    void listInventory().then(setItems);
  }, []);
  useEffect(() => {
    load();
  }, [load, completed]);

  const projects = useMemo(
    () =>
      [
        ...new Set(
          (items ?? [])
            .map((item) => item.project)
            .filter((value): value is string => Boolean(value)),
        ),
      ].sort(),
    [items],
  );
  const visible = useMemo(() => {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    return (items ?? []).filter((item) => {
      if (project !== 'all' && item.project !== project) return false;
      const haystack = [
        item.title,
        item.website,
        item.creator,
        item.license,
        item.notes,
        item.localFilename,
        ...item.tags,
      ]
        .join(' ')
        .toLowerCase();
      return terms.every((term) => haystack.includes(term));
    });
  }, [items, query, project]);

  const exportAs = (format: ExportFormat) => {
    const date = new Date().toISOString().slice(0, 10);
    if (format === 'csv')
      saveFile(inventoryToCsv(visible), `mediagrab-inventory-${date}.csv`, 'text/csv');
    else if (format === 'json')
      saveFile(inventoryToJson(visible), `mediagrab-inventory-${date}.json`, 'application/json');
    else
      saveFile(
        inventoryToMarkdown(visible, new Date()),
        `mediagrab-inventory-${date}.md`,
        'text/markdown',
      );
  };

  return (
    <div>
      <PageHeader
        title="Media inventory"
        description="Every file you saved, with its source and the attribution you need when you reuse it."
        actions={
          <>
            <Button icon={FileDown} disabled={visible.length === 0} onClick={() => exportAs('csv')}>
              Export CSV
            </Button>
            <Button
              icon={FileDown}
              disabled={visible.length === 0}
              onClick={() => exportAs('json')}
            >
              Export JSON
            </Button>
            <Button icon={FileDown} disabled={visible.length === 0} onClick={() => exportAs('md')}>
              Export Markdown
            </Button>
          </>
        }
      />
      <div className="px-6 pt-4">
        <Notice>
          Creator and licence are filled in only when the page states them. An empty licence does
          not mean the media is free to reuse: check the source and add what you learn.
        </Notice>
      </div>
      <div className="flex flex-wrap items-center gap-2 px-6 py-3">
        <label className="relative min-w-[220px] flex-1">
          <Search
            className="pointer-events-none absolute top-2 left-2.5 size-4 text-faint"
            aria-hidden
          />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search titles, creators, tags and notes"
            aria-label="Search the inventory"
            className="h-8 w-full rounded-md border border-line-strong bg-surface pr-2 pl-8 text-[13px] placeholder:text-faint"
          />
        </label>
        <Select
          label="Project"
          value={project}
          onChange={setProject}
          options={[
            { value: 'all', label: 'All projects' },
            ...projects.map((value) => ({ value, label: value })),
          ]}
        />
      </div>
      {items === null ? null : visible.length === 0 ? (
        <EmptyState
          icon={NotebookPen}
          title={items.length === 0 ? 'Your inventory is empty' : 'Nothing matches'}
        >
          {items.length === 0
            ? 'Files you download are added here automatically, so you can keep track of where they came from.'
            : 'Try another search or project.'}
        </EmptyState>
      ) : (
        <div className="px-6 pb-6">
          <div className="relative overflow-x-auto rounded-lg border border-line bg-surface">
            <table className="w-full min-w-[860px] text-left text-[13px]">
              <thead className="border-b border-line bg-raised text-[12px] text-muted">
                <tr>
                  <th className="px-4 py-2 font-medium">Media</th>
                  <th className="px-3 py-2 font-medium">Source</th>
                  <th className="px-3 py-2 font-medium">Creator</th>
                  <th className="px-3 py-2 font-medium">Licence</th>
                  <th className="px-3 py-2 font-medium">Project and tags</th>
                  <th className="px-3 py-2 font-medium">Saved</th>
                  <th className="px-3 py-2">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {visible.map((item) => (
                  <tr key={item.id}>
                    <td className="max-w-[280px] px-4 py-2.5">
                      <div className="flex items-center gap-2.5">
                        <span
                          className={cx(
                            'h-7 w-[3px] shrink-0 rounded-full',
                            CATEGORY_META[item.category].lane,
                          )}
                          aria-hidden
                        />
                        <div className="min-w-0">
                          <div className="truncate font-medium" title={item.title}>
                            {item.title}
                          </div>
                          <div
                            className="truncate text-[12px] text-faint"
                            title={item.localFilename}
                          >
                            {item.localFilename}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td
                      className="max-w-[180px] truncate px-3 py-2.5 text-muted"
                      title={item.sourcePageUrl ?? undefined}
                    >
                      {item.siteName ?? item.website ?? 'Unknown'}
                    </td>
                    <td className="px-3 py-2.5">
                      {item.creator ?? <span className="text-faint">Not stated</span>}
                    </td>
                    <td className="px-3 py-2.5">
                      {item.license ??
                        (item.licenseUrl ? (
                          <span className="break-all">{item.licenseUrl}</span>
                        ) : (
                          <span className="text-faint">Not stated</span>
                        ))}
                    </td>
                    <td className="px-3 py-2.5 text-muted">
                      {[item.project, ...item.tags].filter(Boolean).join(', ') || (
                        <span className="text-faint">None</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-muted tabular">
                      {new Date(item.downloadedAt).toLocaleDateString()}
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex justify-end gap-0.5">
                        <IconButton
                          label={`Edit attribution for ${item.title}`}
                          icon={Pencil}
                          onClick={() => setEditing(item)}
                        />
                        <IconButton
                          label={`Remove ${item.title} from the inventory`}
                          icon={Trash2}
                          onClick={() => void deleteInventoryItems([item.id]).then(load)}
                        />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {editing ? (
        <AttributionEditor
          item={editing}
          onClose={() => setEditing(null)}
          onSave={(item) =>
            void putInventoryItem(item).then(() => {
              setEditing(null);
              load();
            })
          }
        />
      ) : null}
    </div>
  );
}

function Field({
  label,
  children,
  hint,
}: {
  label: string;
  children: React.ReactNode;
  hint?: string;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-[13px] font-medium">{label}</span>
      {children}
      {hint ? <span className="mt-1 block text-[12px] text-muted">{hint}</span> : null}
    </label>
  );
}

const INPUT = 'h-8 w-full rounded-md border border-line-strong bg-surface px-2.5 text-[13px]';

function AttributionEditor({
  item,
  onClose,
  onSave,
}: {
  item: InventoryItem;
  onClose: () => void;
  onSave: (item: InventoryItem) => void;
}) {
  const [draft, setDraft] = useState({
    title: item.title,
    creator: item.creator ?? '',
    license: item.license ?? '',
    licenseUrl: item.licenseUrl ?? '',
    project: item.project ?? '',
    tags: item.tags.join(', '),
    notes: item.notes,
  });
  const licenseUrlValid =
    draft.licenseUrl.trim() === '' || safeExternalUrl(draft.licenseUrl.trim()) != null;
  const set =
    (key: keyof typeof draft) =>
    (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setDraft((current) => ({ ...current, [key]: event.target.value }));
  return (
    <Sheet title="Edit attribution" onClose={onClose}>
      <form
        className="space-y-3 p-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!licenseUrlValid) return;
          onSave({
            ...item,
            title: cleanText(draft.title, 200) ?? item.title,
            creator: cleanText(draft.creator, 200),
            license: cleanText(draft.license, 300),
            licenseUrl: draft.licenseUrl.trim() ? safeExternalUrl(draft.licenseUrl.trim()) : null,
            project: cleanText(draft.project, 80),
            tags: [
              ...new Set(
                draft.tags
                  .split(',')
                  .map((tag) => cleanText(tag, 40))
                  .filter((tag): tag is string => tag != null),
              ),
            ].slice(0, 30),
            notes: draft.notes.slice(0, 4000),
          });
        }}
      >
        <Field label="Title">
          <input className={INPUT} value={draft.title} onChange={set('title')} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Creator">
            <input
              className={INPUT}
              value={draft.creator}
              onChange={set('creator')}
              placeholder="Not stated"
            />
          </Field>
          <Field label="Licence">
            <input
              className={INPUT}
              value={draft.license}
              onChange={set('license')}
              placeholder="For example CC BY 4.0"
            />
          </Field>
        </div>
        <Field
          label="Licence link"
          hint={licenseUrlValid ? undefined : 'Use a full http(s) link, or leave it empty.'}
        >
          <input
            className={cx(INPUT, !licenseUrlValid && 'border-danger')}
            value={draft.licenseUrl}
            onChange={set('licenseUrl')}
            placeholder="https://"
          />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Project">
            <input className={INPUT} value={draft.project} onChange={set('project')} />
          </Field>
          <Field label="Tags" hint="Separate tags with commas.">
            <input className={INPUT} value={draft.tags} onChange={set('tags')} />
          </Field>
        </div>
        <Field label="Notes">
          <textarea
            className="min-h-24 w-full rounded-md border border-line-strong bg-surface px-2.5 py-2 text-[13px]"
            value={draft.notes}
            onChange={set('notes')}
          />
        </Field>
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <button
            type="submit"
            disabled={!licenseUrlValid}
            className="inline-flex h-8 items-center rounded-md bg-action px-3 text-[13px] font-medium text-action-ink disabled:opacity-50"
          >
            Save attribution
          </button>
        </div>
      </form>
    </Sheet>
  );
}
