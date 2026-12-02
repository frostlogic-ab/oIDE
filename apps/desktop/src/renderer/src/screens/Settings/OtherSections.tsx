import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { TELEMETRY_EVENT_NAMES, TELEMETRY_EVENTS, TIP_IDS, type Project, type Settings, type TelemetryStatus } from '@oide/protocol';
import { ACCENT_OPTIONS, Toggle, cn } from '@oide/ui';
import { invokeOr, ipcErrorMessage, oide } from '../../lib/bridge';
import { INCLUDED, NEVER_SENT } from '../../components/TelemetryConsent';
import { useProjects } from '../../stores/projects';
import { useSettings } from '../../stores/settings';
import { navigate, settingsAnchorId } from '../../stores/router';
import { toast } from '../../stores/ui';
import { trackTipsReset } from '../../lib/telemetry';
import type { LoadError } from './index';
import { themeOptions } from '../../extensions/model';
import { useExtensions } from '../../extensions/store';
import { H1, Rd, Row, Sec, outlineBtn, savePatch } from './ui';
import { ProjectChecksEditor } from './ProjectChecksEditor';
import { ProjectAutoMerge } from './ProjectAutoMerge';
import { ProjectLocalMerge } from './ProjectLocalMerge';
import { ProjectKeepBoth } from './ProjectKeepBoth';
import { ProjectLeftovers } from './ProjectLeftovers';

/* ---------------------------------------------------------------- Projects */

export function ProjectsSection({ projects, errors, settings }: { projects: Project[]; errors: LoadError[]; settings: Settings | null }) {
  const setTrust = async (p: Project, trusted: boolean) => {
    try {
      const updated = await oide.invoke('projects.trust', { projectId: p.id, trusted });
      useProjects.getState().set(useProjects.getState().list.map((x) => (x.id === p.id ? updated : x)));
    } catch (err) {
      toast(`Could not change trust for ${p.name}: ${ipcErrorMessage(err)}`, 'error');
    }
  };
  return (
    <>
      <H1>Projects</H1>
      <Rd>
        Each open project can carry its own settings in a <span className="font-mono">.oide/</span> folder (config, permissions, techniques, extensions). Untrusted projects ignore its setup command, allow rules
        and project MCP servers. Checks (<span className="font-mono">.oide/checks.json</span>) run only in trusted projects, and only after you accept the list on this computer.
      </Rd>
      <Sec>Open projects</Sec>
      {projects.length === 0 && <Rd className="mt-3">No projects open.</Rd>}
      {projects.map((p) => {
        const errs = errors.filter((e) => e.projectId === p.id);
        return (
          <div key={p.id} id={settingsAnchorId('project', p.id)} tabIndex={-1} className="pb-3.5 border-b border-line-6 outline-none scroll-mt-4">
            <Row
              title={p.name}
              desc={
                <>
                  <span className="font-mono text-[11.5px]">{p.path}</span>
                  {errs.map((e) => (
                    <span key={e.file} className="block mt-1 text-warn">
                      <span className="font-mono">{e.file}</span>: {e.message}
                    </span>
                  ))}
                </>
              }
            >
              {({ titleId }) => (
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" className="accent-accent" aria-describedby={titleId} checked={p.trusted} onChange={(e) => void setTrust(p, e.target.checked)} />
                  Trusted
                </label>
              )}
            </Row>
            <div id={settingsAnchorId('checks', p.id)} tabIndex={-1} className="outline-none scroll-mt-4">
              <ProjectChecksEditor project={p} />
            </div>
            {settings && (
              <div id={settingsAnchorId('auto-merge', p.id)} tabIndex={-1} className="outline-none scroll-mt-4">
                <ProjectAutoMerge project={p} settings={settings} />
              </div>
            )}
            {settings && (
              <div id={settingsAnchorId('local-merge', p.id)} tabIndex={-1} className="outline-none scroll-mt-4">
                <ProjectLocalMerge project={p} settings={settings} />
              </div>
            )}
            {settings && (
              <div id={settingsAnchorId('keep-both', p.id)} tabIndex={-1} className="outline-none scroll-mt-4">
                <ProjectKeepBoth project={p} settings={settings} />
              </div>
            )}
            <div id={settingsAnchorId('leftovers', p.id)} tabIndex={-1} className="outline-none scroll-mt-4">
              <ProjectLeftovers project={p} />
            </div>
          </div>
        );
      })}
    </>
  );
}

/* ---------------------------------------------------------- Artifacts & claude.ai */

export function ArtifactsSection() {
  return (
    <>
      <H1>Artifacts &amp; claude.ai</H1>
      <Rd>Designs, docs and whiteboards that you and your agents share.</Rd>
      <Sec>Where they live</Sec>
      <Row title="Shared with the team" desc={<>Saved in the project's <span className="font-mono">.oide/artifacts/</span> folder, so they travel with the repo through git.</>}>
        {() => null}
      </Row>
      <Row title="Personal" desc="Saved in oIDE's app data on this computer only.">
        {() => null}
      </Row>
      <Sec>claude.ai</Sec>
      <Row
        title="New artifact from a claude.ai link"
        desc="Paste the link in Artifacts › New artifact. An agent opens it with your Claude Code CLI and copies its files into oIDE; Update gets the latest version later. oIDE never downloads from claude.ai itself, and nothing syncs on its own."
      >
        {() => (
          <button type="button" className={outlineBtn} onClick={() => navigate('artifacts', {})}>
            Open Artifacts
          </button>
        )}
      </Row>
      <Row title="Open in claude.ai" desc="Artifacts that came from claude.ai keep their link and open it in your browser.">
        {() => null}
      </Row>
    </>
  );
}

/* -------------------------------------------------------------------- Appearance */

export function AppearanceSection({ settings }: { settings: Settings }) {
  const current = settings.ui.accent.toUpperCase();
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  // Accents come from the themes extensions contribute (built in: Accent themes); the canvas's
  // four colours are the fallback when no theme extension is on.
  const installed = useExtensions((s) => s.installed);
  const themes = useMemo(() => themeOptions(installed), [installed]);
  const accents: ReadonlyArray<{ id: string; label: string; value: string }> = themes.length ? themes.map((t) => ({ id: t.key, label: t.label, value: t.value })) : ACCENT_OPTIONS;
  const pick = (i: number) => {
    const o = accents[(i + accents.length) % accents.length]!;
    void savePatch({ ui: { accent: o.value } });
    refs.current[accents.indexOf(o)]?.focus();
  };
  const idx = Math.max(0, accents.findIndex((o) => o.value.toUpperCase() === current));
  return (
    <>
      <H1>Appearance</H1>
      <Rd>oIDE uses one dark theme. Pick the accent for buttons, focus rings and the selected rail item.</Rd>
      <Row title="Accent colour" desc={`${accents[idx]!.label} · ${accents[idx]!.value}${themes[idx] ? ` · from ${themes[idx].extension}` : ''}`}>
        {({ titleId, descId }) => (
          <div
            role="radiogroup"
            aria-labelledby={titleId}
            aria-describedby={descId}
            className="flex gap-2"
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                e.preventDefault();
                pick(idx + 1);
              } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                e.preventDefault();
                pick(idx - 1);
              }
            }}
          >
            {accents.map((o, i) => {
              const on = i === idx;
              return (
                <button
                  key={o.id}
                  ref={(el) => {
                    refs.current[i] = el;
                  }}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  aria-label={o.label}
                  tabIndex={on ? 0 : -1}
                  onClick={() => pick(i)}
                  className={cn('w-8 h-8 rounded-full border-2 p-0 flex items-center justify-center', on ? 'border-ink' : 'border-transparent hover:border-line-hover')}
                >
                  <span className="w-6 h-6 rounded-full block" style={{ background: o.value }} />
                </button>
              );
            })}
          </div>
        )}
      </Row>
      <SidebarWidthsRow settings={settings} />
      <TeachingTipsRow settings={settings} />
    </>
  );
}

/** Sidebar widths are set by dragging each sidebar's edge; this puts them all back to the defaults. */
function SidebarWidthsRow({ settings }: { settings: Settings }) {
  const resized = Object.keys(settings.ui.panelWidths ?? {}).length;
  return (
    <Row
      title="Sidebar widths"
      desc={`Drag the edge of any sidebar to resize it; double-click the edge to reset that one. ${resized === 0 ? 'All sidebars use their default width.' : `${resized} ${resized === 1 ? 'sidebar has' : 'sidebars have'} a custom width.`}`}
    >
      {({ descId }) => (
        <button type="button" className={outlineBtn} aria-describedby={descId} disabled={resized === 0} onClick={() => void savePatch({ ui: { panelWidths: null } })}>
          Reset sidebar widths
        </button>
      )}
    </Row>
  );
}

/**
 * One-time teaching tips (components/OnceTip.tsx) show once, ever: this clears `ui.tipsSeen`, so each
 * shows once more when its moment comes, still one at a time. No new mechanism.
 */
function TeachingTipsRow({ settings }: { settings: Settings }) {
  const known: readonly string[] = TIP_IDS;
  const seen = TIP_IDS.filter((id) => settings.ui.tipsSeen.includes(id)).length;
  const [busy, setBusy] = useState(false);
  const reset = async () => {
    const before = useSettings.getState().settings;
    if (!before) return;
    // Ids from a newer oIDE (not in this build's TIP_IDS) stay: this build cannot show them again.
    const tipsSeen = before.ui.tipsSeen.filter((id) => !known.includes(id));
    setBusy(true);
    // Clear the local copy first: a tip that shows meanwhile saves itself on top of the cleared list
    // (`markTipSeen` writes the whole list) instead of writing every old id back.
    useSettings.setState({ settings: { ...before, ui: { ...before.ui, tipsSeen } } });
    const saved = await savePatch({ ui: { tipsSeen } });
    setBusy(false);
    if (!saved) {
      // Not saved: put the list back unless something else changed it since.
      const now = useSettings.getState().settings;
      if (now && now.ui.tipsSeen === tipsSeen) useSettings.setState({ settings: { ...now, ui: { ...now.ui, tipsSeen: before.ui.tipsSeen } } });
      return;
    }
    trackTipsReset(seen);
    toast('Tips will show again as you use oIDE', 'success');
  };
  return (
    <Row
      title="Teaching tips"
      desc={`Short tips point out a feature the first time you meet it, once each. ${seen === 0 ? 'No tips seen yet.' : `${seen} of ${TIP_IDS.length} seen.`}`}
    >
      {({ descId }) => (
        <button type="button" className={outlineBtn} aria-describedby={descId} disabled={busy || seen === 0} onClick={() => void reset()}>
          Show tips again
        </button>
      )}
    </Row>
  );
}

/* ------------------------------------------------------------------------ Editor */

export function EditorSection({ settings }: { settings: Settings }) {
  const [busy, setBusy] = useState(false);
  const save = async (patch: Record<string, unknown>) => {
    setBusy(true);
    await savePatch(patch);
    setBusy(false);
  };
  return (
    <>
      <H1>Editor</H1>
      <Rd>How files you edit in Files are written to disk.</Rd>
      <Row
        title="Auto save"
        desc="Write an edited file a moment after you stop typing, and before its tab closes, so there is no need to press Ctrl+S (Cmd+S on a Mac). Off: a file is written only when you press Ctrl+S or Save."
      >
        {({ titleId, descId }) => (
          <Toggle
            aria-labelledby={titleId}
            aria-describedby={descId}
            disabled={busy}
            checked={settings.editor.autoSave}
            onChange={(on) => void save({ editor: { autoSave: on } })}
          />
        )}
      </Row>
    </>
  );
}

/* ----------------------------------------------------------------------- Privacy */

/**
 * Sites every artifact preview may load assets from (ADR 0032): added with "Always allow" in a
 * preview's "Allow this site?" bar, removed here. Removing one blocks it again from the next load.
 */
function PreviewSites({ hosts, busy, onSave }: { hosts: readonly string[]; busy: boolean; onSave(hosts: string[]): void }) {
  const titleId = useId();
  return (
    <div className="py-3.5 border-b border-line-6 flex flex-col gap-2">
      <div className="flex flex-col gap-[3px]">
        <span id={titleId} className="font-semibold">
          Sites artifact previews may load from
        </span>
        <Rd>
          Previews load nothing from the web on their own. When a design needs fonts, images, styles or scripts from a site, the preview asks first; sites you always allow are listed here and
          apply to every artifact.
        </Rd>
      </div>
      {hosts.length === 0 ? (
        <Rd className="text-ink-4">No sites yet.</Rd>
      ) : (
        <ul aria-labelledby={titleId} className="m-0 p-0 list-none flex flex-col rounded-md border border-line-3 divide-y divide-line-6">
          {hosts.map((h) => (
            <li key={h} className="flex items-center gap-3 px-3 py-1.5">
              <span className="flex-1 min-w-0 font-mono text-[12px] text-ink-2 break-all">{h}</span>
              <button type="button" className={outlineBtn} disabled={busy} aria-label={`Remove ${h}`} onClick={() => onSave(hosts.filter((x) => x !== h))}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const UNAVAILABLE: Record<string, string> = {
  'compiled-out': 'This build of oIDE has no telemetry endpoint, so it never sends anything.',
  'do-not-track': 'DO_NOT_TRACK is set in your environment, so oIDE sends nothing and the switches stay off.',
  env: 'OIDE_TELEMETRY=0 is set in your environment, so oIDE sends nothing and the switches stay off.',
  test: 'Telemetry is off in test runs.',
};

export function PrivacySection({ settings }: { settings: Settings }) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<TelemetryStatus | null>(null);
  const [showSent, setShowSent] = useState(false);
  useEffect(() => {
    void invokeOr('telemetry.status', undefined, null).then(setStatus, () => undefined);
  }, [settings.privacy.usageAnalytics, settings.privacy.errorReports]);
  const available = status?.available ?? false;
  const save = async (patch: Record<string, unknown>) => {
    setBusy(true);
    await savePatch(patch);
    setBusy(false);
  };
  // Changing a switch here answers the first-run question too: it is not asked again.
  const setPrivacy = (key: 'usageAnalytics' | 'errorReports', on: boolean) => void save({ privacy: { [key]: on, consentAnswered: true } });
  return (
    <>
      <H1>Privacy</H1>
      <Rd>oIDE never reads, stores or sends your Claude credentials. Your code, prompts and paths stay on this computer.</Rd>
      <Sec>Usage and crash reports</Sec>
      <Rd className="mt-2 block">
        Both are off unless you turn them on. Sharing them helps us make oIDE better for you. Only how the app is used is sent, never your code, prompts or project information. Turning a switch off
        stops sending at once. With usage analytics off, oIDE still sends which screen is open, with a random id that lasts until you quit and nothing else, so we can count how many copies
        are running.
      </Rd>
      {status && !available && status.reason && (
        <Rd className="mt-2 block text-warn" id="telemetry-unavailable">
          {UNAVAILABLE[status.reason]}
        </Rd>
      )}
      <Row title="Share anonymous usage analytics" desc="Screens you open, features you use, counts, timings and performance, with a random install id. Never names, paths or content.">
        {({ titleId, descId }) => (
          <Toggle
            aria-labelledby={titleId}
            aria-describedby={descId}
            disabled={busy || !available}
            checked={available && settings.privacy.usageAnalytics}
            onChange={(on) => setPrivacy('usageAnalytics', on)}
          />
        )}
      </Row>
      <Row title="Send crash and error reports" desc="The kind of error, its message with paths, names, links and tokens removed, and where it happened in oIDE’s own code.">
        {({ titleId, descId }) => (
          <Toggle
            aria-labelledby={titleId}
            aria-describedby={descId}
            disabled={busy || !available}
            checked={available && settings.privacy.errorReports}
            onChange={(on) => setPrivacy('errorReports', on)}
          />
        )}
      </Row>
      <div className="py-3">
        <button type="button" className={outlineBtn} aria-expanded={showSent} aria-controls="telemetry-sent" onClick={() => setShowSent((v) => !v)}>
          {showSent ? 'Hide what’s sent' : 'See what’s sent'}
        </button>
        {showSent && <WhatIsSent />}
      </div>
      <Sec>Package versions</Sec>
      <Row
        title="Show newer npm versions"
        desc="When a package.json is open in Files, oIDE asks the public npm registry for the latest version of each dependency it lists. Only package names are sent. Scopes your project's .npmrc sends to another registry are never asked about."
      >
        {({ titleId, descId }) => (
          <Toggle
            aria-labelledby={titleId}
            aria-describedby={descId}
            disabled={busy}
            checked={settings.editor.npmVersions}
            onChange={(on) => void save({ editor: { npmVersions: on } })}
          />
        )}
      </Row>
      <Sec>Artifact previews</Sec>
      <PreviewSites hosts={settings.artifacts.allowedHosts} busy={busy} onSave={(allowedHosts) => void save({ artifacts: { allowedHosts } })} />
      <Sec>On this computer</Sec>
      <Row
        title="Save crash reports on this computer"
        desc="Off by default. When on, oIDE keeps crash summaries on this computer only, with paths, prompts and code removed, for you to copy into a bug report. Nothing is uploaded by this switch. Turning it off deletes them."
      >
        {({ titleId, descId }) => (
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              className="accent-accent"
              aria-labelledby={titleId}
              aria-describedby={descId}
              disabled={busy}
              checked={settings.ui.crashReports}
              onChange={(e) => void save({ ui: { crashReports: e.target.checked } })}
            />
            Save
          </label>
        )}
      </Row>
    </>
  );
}

/** Everything telemetry can send, generated from the catalogue in packages/protocol/src/telemetry.ts. */
function WhatIsSent() {
  return (
    <div id="telemetry-sent" className="mt-3 p-3.5 rounded-lg border border-line-2 bg-panel flex flex-col gap-3 text-[12.5px] text-ink-2">
      <ul className="m-0 pl-4 flex flex-col gap-1.5">
        {INCLUDED.map((i) => (
          <li key={i.title}>
            <span className="text-ink">{i.title}:</span> {i.detail}
          </li>
        ))}
      </ul>
      <p className="m-0 text-ink-3">{NEVER_SENT}</p>
      <p className="m-0 text-ink-3">
        Screen views are sent as names such as <span className="font-mono">/wall</span> or <span className="font-mono">/settings/privacy</span>. These are all the events oIDE can send, with the only
        values they may carry:
      </p>
      <dl className="m-0 flex flex-col gap-2">
        {TELEMETRY_EVENT_NAMES.map((name) => (
          <div key={name}>
            <dt className="font-mono text-[12px] text-ink">{name}</dt>
            <dd className="m-0 text-ink-3">
              {TELEMETRY_EVENTS[name].question}
              {Object.keys(TELEMETRY_EVENTS[name].props.shape).length > 0 && (
                <span className="block font-mono text-[11.5px]">{Object.keys(TELEMETRY_EVENTS[name].props.shape).join(', ')}</span>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
