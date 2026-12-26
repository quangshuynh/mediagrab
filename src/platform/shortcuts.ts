import { ext } from './browser';

/** The commands of the manifest, by name. The browser decides which keys start them. */
export const COMMANDS = {
  /** The browser's own command for a click on the toolbar button: it opens the popup. */
  scan: '_execute_action',
  downloads: 'open-downloads',
} as const;

export type Command = (typeof COMMANDS)[keyof typeof COMMANDS];

/** The keys that are set now. A command without any has an empty text. */
export async function readShortcuts(): Promise<Record<Command, string>> {
  const commands = await ext.commands.getAll();
  const keysOf = (command: Command) =>
    commands.find(({ name }) => name === command)?.shortcut ?? '';
  return {
    [COMMANDS.scan]: keysOf(COMMANDS.scan),
    [COMMANDS.downloads]: keysOf(COMMANDS.downloads),
  };
}

/** Opens the browser's page for shortcuts: only there can they be changed. */
export async function openShortcutSettings(): Promise<void> {
  await ext.tabs.create({ url: 'chrome://extensions/shortcuts' });
}
