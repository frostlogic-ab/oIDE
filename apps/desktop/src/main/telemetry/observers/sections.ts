import type { CommandName, EventName } from '@oide/protocol';
import { agentEvents } from './agent-events.js';
import { agents } from './agents.js';
import { artifacts } from './artifacts.js';
import { files } from './files.js';
import { projects } from './projects.js';
import { settings } from './settings.js';
import { sourceControl } from './source-control.js';
import type { CommandHandler, EmittedHandler, FailureHandler, ObserverSection } from './state.js';
import { vault } from './vault.js';

/**
 * Every observer section, named like the protocol catalogue's sections. A new event goes into the
 * section it belongs to; a command name belongs to one section only (`sections.test.ts`).
 * Order matters only for emitted events several sections watch: source control reads a summary's PR
 * before agents report its archive, as they always did.
 */
export const OBSERVER_SECTIONS: readonly ObserverSection[] = [
  sourceControl,
  agents,
  files,
  projects,
  artifacts,
  settings,
  vault,
  agentEvents,
];

/** Command (or failure) names that more than one section handles, with the sections that do. */
export function duplicateNames(
  sections: readonly ObserverSection[],
  key: 'commands' | 'failures',
): Array<{ name: string; sections: string[] }> {
  const owners = new Map<string, string[]>();
  for (const s of sections)
    for (const name of Object.keys(s[key] ?? {})) owners.set(name, [...(owners.get(name) ?? []), s.name]);
  return [...owners].filter(([, by]) => by.length > 1).map(([name, by]) => ({ name, sections: by }));
}

export interface Dispatch {
  commands: ReadonlyMap<CommandName, CommandHandler>;
  failures: ReadonlyMap<CommandName, FailureHandler>;
  emitted: ReadonlyMap<EventName, readonly EmittedHandler[]>;
}

/** One lookup over the sections' maps (the first section wins a duplicate name; the test refuses one). */
export function buildDispatch(sections: readonly ObserverSection[]): Dispatch {
  const commands = new Map<CommandName, CommandHandler>();
  const failures = new Map<CommandName, FailureHandler>();
  const emitted = new Map<EventName, EmittedHandler[]>();
  for (const s of sections) {
    for (const [name, h] of Object.entries(s.commands ?? {}) as Array<[CommandName, CommandHandler]>)
      if (!commands.has(name)) commands.set(name, h);
    for (const [name, h] of Object.entries(s.failures ?? {}) as Array<[CommandName, FailureHandler]>)
      if (!failures.has(name)) failures.set(name, h);
    for (const [event, h] of Object.entries(s.emitted ?? {}) as Array<[EventName, EmittedHandler]>)
      emitted.set(event, [...(emitted.get(event) ?? []), h]);
  }
  return { commands, failures, emitted };
}
