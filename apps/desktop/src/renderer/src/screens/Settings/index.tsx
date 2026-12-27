/**
 * Settings (docs/wiki/raw/design/Settings.dc.html). Section list on the left, one section on the
 * right. Every control saves on change through `settings.update` (deep-merge patch) or the
 * section's own IPC command; see docs/wiki/pages/screen-settings.md.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { FocusPreset, Technique } from '@oide/protocol';
import { Spinner, cn } from '@oide/ui';
import { invokeOr } from '../../lib/bridge';
import { matchesWords, queryWords } from '../../lib/search';
import { useProjects } from '../../stores/projects';
import { extensionSettingsId, settingsAnchorId, useRouter } from '../../stores/router';
import { useSettings } from '../../stores/settings';
import { AgentsSection } from './AgentsSection';
import { AntigravitySection } from './AntigravitySection';
import { CodexSection } from './CodexSection';
import { ClaudeCodeSection } from './ClaudeCodeSection';
import { DiagnosticsSection } from './DiagnosticsSection';
import { KeysSection } from './KeysSection';
import { OrchestratorSection } from './OrchestratorSection';
import { AppearanceSection, ArtifactsSection, EditorSection, PrivacySection, ProjectsSection } from './OtherSections';
import { PermissionsSection } from './PermissionsSection';
import { useProjectPanels } from './ProjectPanels';
import { TechniquesSection } from './TechniquesSection';
import { UpdatesSection } from './UpdatesSection';
import { ExtensionSettingsSection } from '../../extensions/ExtensionSettingsSection';
import { ResizableAside } from '../../components/ResizableAside';
import { PANELS } from '../../lib/panels';

export type SectionId = 'cli' | 'models' | 'antigravity' | 'codex' | 'agents' | 'orchestrator' | 'tech' | 'perms' | 'projects' | 'artifacts' | 'ext' | 'keys' | 'look' | 'editor' | 'privacy' | 'updates' | 'diag';
export interface LoadError {
  projectId?: string;
  file: string;
  message: string;
}

/**
 * Nav groups (ADR 0030): each agent CLI has its own section under "Agent CLIs" (Claude Code, Antigravity,
 * Codex, later Cursor); what applies to every agent sits under "Work"; the app itself under "App".
 */
export const SECTION_GROUPS = [
  { id: 'clis', label: 'Agent CLIs' },
  { id: 'work', label: 'Work' },
  { id: 'app', label: 'App' },
] as const;
export type SectionGroup = (typeof SECTION_GROUPS)[number]['id'];

/**
 * Sections in nav order, with the words their rows contain (for Search settings). A section with a
 * `parent` is a tab of that section: the nav shows the parent (search results show the tab too).
 */
export const SECTIONS: Array<{ id: SectionId; label: string; keywords: string; group: SectionGroup; parent?: SectionId }> = [
  { id: 'cli', label: 'Claude Code', group: 'clis', keywords: 'claude cli path version account accounts subscription sign in plan default mode bypass permissions extra flags' },
  { id: 'models', label: 'Claude Code › Models', group: 'clis', parent: 'cli', keywords: 'models default focus presets cheap balanced quality effort opus sonnet haiku fable versions latest pinned your models custom local bedrock vertex api key endpoint test connection' },
  { id: 'antigravity', label: 'Antigravity', group: 'clis', keywords: 'antigravity agy google gemini cli path version sign in subscription plan default model thinking level mode bypass permissions extra flags acp' },
  { id: 'codex', label: 'Codex', group: 'clis', keywords: 'codex openai chatgpt gpt cli path version sign in login plan usage default model mode bypass permissions extra flags app-server' },
  { id: 'agents', label: 'Agents', group: 'work', keywords: 'max running queue worktree location clean up context amber compact notifications fetch remotes default agent cli checks verification submit verify reviewer independent review send back rounds cross-vendor other cli same cli antigravity claude code' },
  { id: 'orchestrator', label: 'Orchestrator', group: 'work', keywords: 'orchestrator voice talk tell me when agents finish need me announce events notices told at once what matters now everything spoken on off start stop cli model effort faster drive background speed openai realtime gemini live api key microphone push to talk tap send when i pause press again dictate dictation pause before sending wait quiet wake word speech model whisper spoken language start before i finish talking speak replies kokoro countdown approvals bypass all permissions without asking latency' },
  { id: 'tech', label: 'Techniques', group: 'work', keywords: 'techniques prompt adversarial review docs tests quality gates system prompt first message' },
  { id: 'perms', label: 'Permissions', group: 'work', keywords: 'permissions edit files shell commands network allowed denied rules' },
  { id: 'projects', label: 'Projects', group: 'work', keywords: 'projects trust trusted .oide folder checks commands setup command install dependencies typecheck lint test build verification accept landing auto-merge merge method pull request merge into main push verified changes check together batch autopilot builder model preset extensions tools allow list branch rules agent branches worktrees leftover orphan clean up delete merged disk storage' },
  { id: 'artifacts', label: 'Artifacts & claude.ai', group: 'work', keywords: 'artifacts claude.ai import sync designs docs whiteboards versions history keep' },
  { id: 'ext', label: 'Extensions', group: 'app', keywords: 'extensions extension settings secret token keychain browser preview default url marketplace index url' },
  { id: 'keys', label: 'Keyboard shortcuts', group: 'app', keywords: 'keyboard shortcuts keys bindings' },
  { id: 'look', label: 'Appearance', group: 'app', keywords: 'appearance accent colour color theme sidebar width resize teaching tips show tips again hints onboarding' },
  { id: 'editor', label: 'Editor', group: 'app', keywords: 'editor files auto save autosave save automatically ctrl+s cmd+s unsaved changes' },
  { id: 'privacy', label: 'Privacy', group: 'app', keywords: 'privacy telemetry analytics usage statistics crash error reports send share npm registry package versions dependencies' },
  { id: 'updates', label: 'Updates', group: 'app', keywords: 'updates version upgrade channel stable beta check now release download install' },
  { id: 'diag', label: 'Diagnostics', group: 'app', keywords: 'diagnostics logs log folder git version gh node keychain database mcp port report troubleshooting' },
];
const isSection = (s: string | undefined): s is SectionId => SECTIONS.some((x) => x.id === s);

/**
 * Calls `look` once a frame until it returns true, at most about a second (a section can draw a block
 * only after a load); `last` is true on the final try. Returns the cancel function for an effect.
 */
function eachFrame(look: (last: boolean) => boolean): () => void {
  let frames = 0;
  let frame = 0;
  const step = () => {
    if (!look(frames >= 59) && ++frames < 60) frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
  return () => cancelAnimationFrame(frame);
}

/** How long a row found by a search keeps its accent outline. */
export const FOUND_MS = 1600;

/**
 * The first settings row (`Row` in ui.tsx) whose title or description holds every word, in page order.
 * A row inside a collapsed Projects panel counts (the caller opens the panel); one hidden otherwise does not.
 */
export function findSettingsRow(root: ParentNode, words: string[]): HTMLElement | null {
  for (const row of root.querySelectorAll<HTMLElement>('[data-settings-row]')) {
    const hidden = row.closest('[hidden]');
    if (hidden && !hidden.closest('[data-project-panel]')) continue;
    const text = [...row.querySelectorAll('[data-row-label]')].filter((el) => el.closest('[data-settings-row]') === row).map((el) => el.textContent ?? '');
    if (matchesWords(text, words)) return row;
  }
  return null;
}

export default function SettingsScreen() {
  const route = useRouter((s) => s.route);
  const param = route.screen === 'settings' ? route.params.section : undefined;
  const section: SectionId = isSection(param) ? param : 'cli';
  const go = (id: SectionId) => useRouter.getState().replace('settings', { section: id });
  const anchor = route.screen === 'settings' ? route.params.anchor : undefined;
  const anchorProject = route.screen === 'settings' ? route.params.projectId : undefined;
  const extension = route.screen === 'settings' ? route.params.extension : undefined;

  const settings = useSettings((s) => s.settings);
  const projects = useProjects((s) => s.list);
  const [query, setQuery] = useState('');
  // A section chosen from a search: the words to look for in its rows once it has drawn them.
  const [find, setFind] = useState<{ section: SectionId; words: string[] } | null>(null);
  const mainRef = useRef<HTMLElement>(null);
  /** Open a section from the nav; with a search, also land on the row it found there. */
  const choose = (id: SectionId) => {
    const words = queryWords(query);
    setFind(words.length ? { section: id, words } : null);
    go(id);
  };
  const [builtIns, setBuiltIns] = useState<{ presets: FocusPreset[]; techniques: Technique[] } | null>(null);
  const [loadErrors, setLoadErrors] = useState<LoadError[]>([]);

  useEffect(() => {
    void invokeOr('settings.builtIns', undefined, null).then(setBuiltIns);
    void invokeOr('settings.loadErrors', {}, []).then(setLoadErrors);
  }, []);
  // Settings may not be loaded yet (or main has no settings service yet): try once more on mount.
  useEffect(() => {
    if (!settings) void useSettings.getState().load().catch(() => undefined);
  }, [settings]);

  // Opened on a block (the Autopilot readiness panel's actions): scroll to it and focus it once the
  // section has drawn it (a block can wait for a load, so a few frames), then drop the anchor from the
  // route so a later visit starts at the top.
  useEffect(() => {
    const id = extension ? extensionSettingsId(extension) : anchor && settingsAnchorId(anchor, anchorProject);
    if (!id || !settings) return;
    return eachFrame((last) => {
      const el = document.getElementById(id);
      // A block in a collapsed panel (Settings › Projects) waits until its panel has opened.
      if ((!el || el.closest('[hidden]')) && !last) return false;
      if (el) {
        el.scrollIntoView({ block: 'start' });
        el.focus({ preventScroll: true });
      }
      useRouter.getState().replace('settings', { section });
      return true;
    });
    // `settings` only gates the first look: a settings change must not look again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchor, anchorProject, extension, !settings, section]);

  // Chosen from a search: scroll to the first row holding the words, open its Projects panel if it is in
  // a collapsed one, focus it and outline it for a moment. No such row: stay at the top.
  useEffect(() => {
    if (!find || find.section !== section || !settings) return;
    const root = mainRef.current;
    if (!root) return;
    let opened = false;
    return eachFrame((last) => {
      const row = findSettingsRow(root, find.words);
      if (!row) {
        if (last) setFind(null);
        return false;
      }
      if (row.closest('[hidden]')) {
        const panel = row.closest<HTMLElement>('[data-project-panel]')?.dataset.projectPanel;
        if (panel && !opened) useProjectPanels.getState().setExpanded([panel], true);
        opened = true;
        if (!last) return false;
        setFind(null);
        return true;
      }
      const still = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      row.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' });
      row.focus({ preventScroll: true });
      row.setAttribute('data-found', '');
      // Not cleared on cleanup: `setFind(null)` below runs the cleanup at once (a detached row is harmless).
      setTimeout(() => row.removeAttribute('data-found'), FOUND_MS);
      setFind(null);
      return true;
    });
    // `settings` only gates the first look.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [find, section, !settings]);

  // Without a query the nav lists top-level sections; a search also finds tabs (Claude Code › Models).
  // Every word of the query must appear in the section's name or keywords, in any order (`lib/search`).
  const visible = useMemo(() => {
    const words = queryWords(query);
    if (!words.length) return SECTIONS.filter((s) => !s.parent);
    return SECTIONS.filter((s) => matchesWords([s.label, s.keywords], words));
  }, [query]);
  const current = SECTIONS.find((s) => s.id === section);
  const isCurrent = (id: SectionId) => id === section || (!query.trim() && current?.parent === id);

  return (
    <div className="flex-1 min-w-0 flex min-h-0">
      <ResizableAside panel={PANELS.settingsSections} aria-label="Settings sections" className="flex flex-col gap-0.5 px-2.5 py-3.5 bg-panel border-r border-line box-border overflow-y-auto">
        <label htmlFor="sset" className="sr-only">
          Search settings
        </label>
        <input
          id="sset"
          type="search"
          placeholder="Search settings"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && visible[0]) choose(visible[0].id);
          }}
          className="h-[34px] px-2.5 mb-2.5 rounded-md border border-line-3 bg-card text-ink text-[13px] outline-none focus:border-accent placeholder:text-ink-3"
        />
        <nav aria-label="Settings" className="flex flex-col gap-0.5">
          {SECTION_GROUPS.map((g) => {
            const items = visible.filter((s) => s.group === g.id);
            if (!items.length) return null;
            return (
              <div key={g.id} role="group" aria-labelledby={`sset-group-${g.id}`} className="flex flex-col gap-0.5 mb-2">
                <span id={`sset-group-${g.id}`} className="px-2.5 pt-1 pb-0.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-3">
                  {g.label}
                </span>
                {items.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    aria-current={isCurrent(s.id) ? 'page' : undefined}
                    onClick={() => choose(s.id)}
                    className={cn('h-8 px-2.5 border-0 rounded-[7px] text-left text-[13px]', isCurrent(s.id) ? 'bg-selected text-ink' : 'bg-transparent text-ink-2 hover:bg-raised')}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            );
          })}
          {visible.length === 0 && <span className="px-2.5 py-2 text-[12.5px] text-ink-3">No settings match "{query}".</span>}
        </nav>
        <div className="flex-1" />
        <span className="px-2.5 py-2 text-[11.5px] text-ink-3 leading-normal">
          Settings sync with a project's <span className="font-mono">.oide/</span> folder when set per project.
        </span>
      </ResizableAside>

      <main ref={mainRef} data-settings-section={section} className="flex-1 min-w-[360px] overflow-y-auto px-8 py-[22px] box-border">
        <div className="max-w-[760px] flex flex-col">
          {loadErrors.length > 0 && <LoadErrorsBanner errors={loadErrors} projects={projects.map((p) => ({ id: p.id, name: p.name }))} />}
          {!settings ? (
            <div className="flex items-center gap-2 text-ink-3 text-[12.5px] py-10">
              <Spinner /> Loading settings…
            </div>
          ) : section === 'cli' || section === 'models' ? (
            <ClaudeCodeSection settings={settings} tab={section} onTab={(t) => go(t)} builtIns={builtIns?.presets ?? null} />
          ) : section === 'antigravity' ? (
            <AntigravitySection settings={settings} />
          ) : section === 'codex' ? (
            <CodexSection settings={settings} />
          ) : section === 'agents' ? (
            <AgentsSection settings={settings} />
          ) : section === 'orchestrator' ? (
            <OrchestratorSection settings={settings} />
          ) : section === 'tech' ? (
            <TechniquesSection projects={projects} builtIns={builtIns?.techniques ?? null} />
          ) : section === 'perms' ? (
            <PermissionsSection settings={settings} projects={projects} {...(anchorProject ? { initialProjectId: anchorProject } : {})} />
          ) : section === 'projects' ? (
            <ProjectsSection projects={projects} errors={loadErrors} settings={settings} />
          ) : section === 'artifacts' ? (
            <ArtifactsSection settings={settings} />
          ) : section === 'ext' ? (
            <ExtensionSettingsSection />
          ) : section === 'keys' ? (
            <KeysSection />
          ) : section === 'look' ? (
            <AppearanceSection settings={settings} />
          ) : section === 'editor' ? (
            <EditorSection settings={settings} />
          ) : section === 'updates' ? (
            <UpdatesSection settings={settings} />
          ) : section === 'diag' ? (
            <DiagnosticsSection />
          ) : (
            <PrivacySection settings={settings} />
          )}
        </div>
      </main>
    </div>
  );
}

function LoadErrorsBanner({ errors, projects }: { errors: LoadError[]; projects: Array<{ id: string; name: string }> }) {
  return (
    <div role="alert" className="mb-[18px] p-3 rounded-lg border border-warn-line bg-warn-bg text-[12.5px] flex flex-col gap-1.5">
      <span className="font-semibold text-warn">
        {errors.length === 1 ? 'A settings file could not be read' : `${errors.length} settings files could not be read`}
      </span>
      <ul className="list-none m-0 p-0 flex flex-col gap-1 text-ink-2">
        {errors.map((e) => (
          <li key={`${e.projectId ?? ''}:${e.file}`}>
            {e.projectId && <span className="text-ink-3">{projects.find((p) => p.id === e.projectId)?.name ?? e.projectId} · </span>}
            <span className="font-mono text-[12px]">{e.file}</span>: {e.message}
          </li>
        ))}
      </ul>
    </div>
  );
}
