import { useEffect, useState, type ReactNode } from 'react';
import {
  AGENT_PROVIDER_LABELS,
  AGY_DEFAULT_MODEL,
  CODEX_DEFAULT_MODEL,
  MODEL_FAMILIES,
  autopilotStrategyFor,
  type AutopilotModels,
  type CliInfo,
  type Effort,
  type ModelSlot,
  type Project,
  type Settings,
} from '@oide/protocol';
import { cn } from '@oide/ui';
import { invokeOr } from '../../lib/bridge';
import { useAgy } from '../../stores/agy';
import { useCli } from '../../stores/cli';
import { useCodex } from '../../stores/codex';
import { CUSTOM_PREFIX, EFFORTS, availableEfforts, modelLabel, presetsOf } from '../Spawn/spawnModel';
import { Rd, Row, inp, savePatch } from './ui';

/** The Claude Code select's values: the project's default, one model for everything, or a preset (`preset:<id>`). */
const DEFAULT = '';
const ONE_MODEL = 'one-model';
const PRESET = 'preset:';

/**
 * The preset Spawn preselects for the project (`settings.forProject`: its `.oide/config.json` wins over Settings ›
 * Models). Undefined until main answers.
 */
function useDefaultPresetId(projectId: string, globalDefault: string): string | undefined {
  const [id, setId] = useState<string>();
  useEffect(() => {
    let live = true;
    void invokeOr('settings.forProject', { projectId }, null).then(
      (d) => live && setId(d?.presetId ?? globalDefault),
      () => live && setId(globalDefault),
    );
    return () => {
      live = false;
    };
  }, [projectId, globalDefault]);
  return id;
}

/**
 * Settings › Projects › Autopilot: the preset or model Autopilot's builders start with in this project
 * (`agents.autopilot.models[projectId]`, autopilot.md › The model a start uses), per agent CLI. Also the Build stage of
 * the Autopilot screen. Trusted projects only (both places show it only there).
 */
export function ProjectAutopilotModels({ project, settings, onSaved }: { project: Project; settings: Settings; /** A change was saved (the Autopilot screen counts it). */ onSaved?: () => void }) {
  const saved: AutopilotModels = settings.agents.autopilot?.models?.[project.id] ?? {};
  const cli = useCli((s) => s.info);
  const agy = useAgy((s) => s.info);
  const codex = useCodex((s) => s.info);
  const defaultId = useDefaultPresetId(project.id, settings.models.defaultPresetId);
  const [busy, setBusy] = useState(false);

  const presets = presetsOf(settings);
  const customs = settings.models.custom;
  const efforts = availableEfforts(cli);
  // As main starts them: a default preset that is gone is Balanced (`strategyFor`).
  const defaultPreset = presets.find((p) => p.id === defaultId) ?? presets.find((p) => p.id === 'balanced');
  const defaultName = defaultId === undefined ? undefined : defaultId === 'custom' ? 'Custom, last used in Spawn' : defaultPreset?.name;

  /** `null` clears a value, so it is sent only for one that is saved: main would keep it otherwise, and refuse it. */
  const save = async (patch: Record<string, unknown>) => {
    if (Object.keys(patch).length === 0) return;
    setBusy(true);
    const ok = await savePatch({ agents: { autopilot: { models: { [project.id]: patch } } } });
    setBusy(false);
    if (ok) onSaved?.();
  };
  const clearPreset = saved.presetId ? { presetId: null } : {};
  const clearModel = saved.model ? { model: null } : {};
  const saveModel = (slot: ModelSlot) =>
    save({ model: { model: slot.model, ...(slot.effort ? { effort: slot.effort } : saved.model?.effort ? { effort: null } : {}) }, ...clearPreset });

  const choice = saved.model ? ONE_MODEL : saved.presetId ? PRESET + saved.presetId : DEFAULT;
  const choose = (value: string) => {
    if (value === DEFAULT) return save({ ...clearPreset, ...clearModel });
    if (value !== ONE_MODEL) return save({ presetId: value.slice(PRESET.length), ...clearModel });
    // One model starts from the lead of what was chosen until now.
    const lead = (presets.find((p) => p.id === saved.presetId) ?? defaultPreset)?.strategy.lead;
    return saveModel(lead ?? { model: 'opus' });
  };

  const models = [...MODEL_FAMILIES.map((f) => ({ id: f as string, label: modelLabel(f) })), ...customs.map((c) => ({ id: CUSTOM_PREFIX + c.id, label: c.name }))];
  const model = saved.model?.model;
  const modelKnown = !model || models.some((m) => m.id === model);
  const presetGone = !saved.model && !!saved.presetId && !presets.some((p) => p.id === saved.presetId);
  // Asked of the function main starts with, so what this says is what happens.
  const fallsBack = choice !== DEFAULT && !autopilotStrategyFor(settings, project.id, 'claude');

  return (
    <Row
      setting={`agents.autopilot.models.${project.id}`}
      title="Model Autopilot’s agents start with"
      desc="For the agents Autopilot starts in this project from now on, the one that fixes main included. Spawn keeps its own choice, and triage and the reviewer keep their own settings."
      info="Autopilot picks the agent CLI and account first (Settings › Agents › Autopilot), then starts the agent with what you choose here for that CLI. It applies to the agents Autopilot starts in this project from now on, the one that fixes main included; running agents keep their model. Spawn, schedules, triage and the reviewer keep their own settings. A preset or model you delete later falls back to the project’s default. On this computer only."
    >
      {({ titleId, descId }) => (
        <div role="group" aria-labelledby={titleId} aria-describedby={descId} className="flex flex-col gap-2 min-w-0 max-w-full">
          <Field label={AGENT_PROVIDER_LABELS.claude}>
            <select aria-label="Claude Code: preset or model" className={cn(inp, 'max-w-full')} disabled={busy} value={choice} onChange={(e) => void choose(e.target.value)}>
              <option value={DEFAULT}>Project’s default{defaultName ? ` (${defaultName})` : ''}</option>
              {presetGone && <option value={choice}>Deleted preset</option>}
              {presets.map((p) => (
                <option key={p.id} value={PRESET + p.id}>
                  {p.name}
                </option>
              ))}
              <option value={ONE_MODEL}>One model</option>
            </select>
            {saved.model && (
              <>
                <select aria-label="Claude Code: model" className={cn(inp, 'max-w-full')} disabled={busy} value={model} onChange={(e) => void saveModel({ ...saved.model!, model: e.target.value })}>
                  {!modelKnown && <option value={model}>{model!.startsWith(CUSTOM_PREFIX) ? 'Deleted model' : model}</option>}
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
                {efforts.length > 0 && (
                  <select
                    aria-label="Claude Code: effort"
                    className={cn(inp, 'max-w-full')}
                    disabled={busy}
                    value={saved.model.effort ?? ''}
                    onChange={(e) => void saveModel({ model: saved.model!.model, ...(e.target.value ? { effort: e.target.value as Effort } : {}) })}
                  >
                    <option value="">Effort: Default</option>
                    {EFFORTS.filter((x) => efforts.includes(x.value) || x.value === saved.model!.effort).map((x) => (
                      <option key={x.value} value={x.value}>
                        {x.label}
                      </option>
                    ))}
                  </select>
                )}
              </>
            )}
          </Field>
          {fallsBack && (
            <Rd className="block text-warn">
              {presetGone || !modelKnown ? 'It was deleted' : 'A model it uses was deleted'}, so Autopilot starts with the project’s default.
            </Rd>
          )}
          <CliModelField provider="codex" info={codex} saved={saved.codex} fallback={settings.codex.defaultModel} cliDefault={CODEX_DEFAULT_MODEL} busy={busy} onSave={(m) => void save({ codex: m })} />
          <CliModelField provider="antigravity" info={agy} saved={saved.antigravity} fallback={settings.antigravity.defaultModel} cliDefault={AGY_DEFAULT_MODEL} busy={busy} onSave={(m) => void save({ antigravity: m })} />
        </div>
      )}
    </Row>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-2 flex-wrap min-w-0">
      <span className="w-[86px] shrink-0 text-[12.5px] text-ink-2">{label}</span>
      {children}
    </div>
  );
}

/** Codex or Antigravity: its model from Settings, or one that CLI lists. Only when the CLI is found or a model is saved. */
function CliModelField({
  provider,
  info,
  saved,
  fallback,
  cliDefault,
  busy,
  onSave,
}: {
  provider: 'codex' | 'antigravity';
  info: CliInfo | null;
  saved: string | undefined;
  /** That CLI's own model in Settings. */
  fallback: string | undefined;
  /** The slug that leaves the choice to the CLI. */
  cliDefault: string;
  busy: boolean;
  /** `null`: back to Settings' model. */
  onSave: (model: string | null) => void;
}) {
  if (!info?.found && !saved) return null;
  const label = AGENT_PROVIDER_LABELS[provider];
  const models = info?.models ?? [];
  const name = (slug: string | undefined) => (!slug || slug === cliDefault ? `${label}’s default` : (models.find((m) => m.id === slug)?.label ?? slug));
  return (
    <Field label={label}>
      <select aria-label={`${label}: model`} className={cn(inp, 'max-w-full')} disabled={busy} value={saved ?? DEFAULT} onChange={(e) => onSave(e.target.value || null)}>
        <option value={DEFAULT}>From Settings ({name(fallback)})</option>
        {saved && !models.some((m) => m.id === saved) && (
          <option value={saved}>{saved === cliDefault ? name(saved) : `${saved} (not listed by ${label})`}</option>
        )}
        {models.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
      </select>
    </Field>
  );
}
