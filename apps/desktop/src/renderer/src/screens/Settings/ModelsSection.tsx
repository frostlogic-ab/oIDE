import { useState } from 'react';
import {
  KNOWN_MODEL_VERSIONS,
  MODEL_FAMILIES,
  baseModelId,
  latestModelState,
  resolveModel,
  type CliInfo,
  type CustomModel,
  type Effort,
  type FocusPreset,
  type ModelFamily,
  type ModelSlot,
  type ModelStrategy,
  type Settings,
} from '@oide/protocol';
import { Button, Dialog, SegmentedControl, Tabs, cn } from '@oide/ui';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { useCli } from '../../stores/cli';
import { toast } from '../../stores/ui';
import { useVault } from '../../stores/vault';
import { useModelKeys } from './modelKeys';
import { CustomModelForm, PROVIDER_LABEL } from './CustomModelForm';
import { H1, Pills, Rd, Row, Sec, fullOnPhone, inp, outlineBtn, savePatch } from './ui';

const FAMILY_LABEL: Record<string, string> = { haiku: 'Haiku', sonnet: 'Sonnet', opus: 'Opus', fable: 'Fable' };
const EFFORT_LABEL: Record<Effort, string> = { low: 'low', medium: 'medium', high: 'high', xhigh: 'x-high', max: 'max' };
/** Canvas: 32px, 12px, chrome-free card field. Not `inp` (34px / 13px). */
const EFFORT_SELECT = 'h-8 touch:min-h-11 phone:w-full px-2 rounded-md border border-line-3 bg-card text-ink text-[12px] outline-none focus:border-accent box-border';
const EFFORTS: Array<{ value: Effort; label: string }> = [
  { value: 'low', label: 'Effort: Low' },
  { value: 'medium', label: 'Effort: Medium' },
  { value: 'high', label: 'Effort: High' },
  { value: 'xhigh', label: 'Effort: X-High' },
  { value: 'max', label: 'Effort: Max' },
];
const STRATEGIES: Array<{ kind: ModelStrategy['kind']; label: string; desc: string }> = [
  { kind: 'single', label: 'One model', desc: 'Orchestrator and subagents share one model.' },
  { kind: 'subagent-model', label: 'Separate subagent model', desc: 'Subagents always use their own model.' },
  { kind: 'routed', label: 'Routed by orchestrator', desc: 'The orchestrator picks a model per subagent task.' },
];

/** Prefix for custom models in a preset slot (`custom:<id>`). */
export const CUSTOM_PREFIX = 'custom:';


type SlotKey = 'lead' | 'subagents' | 'simple' | 'standard' | 'complex';

function slotsOf(s: ModelStrategy): Array<{ key: SlotKey; label: string; slot: ModelSlot }> {
  if (s.kind === 'single') return [{ key: 'lead', label: 'All agents', slot: s.lead }];
  if (s.kind === 'subagent-model')
    return [
      { key: 'lead', label: 'Orchestrator', slot: s.lead },
      { key: 'subagents', label: 'Subagents', slot: s.subagents },
    ];
  return [
    { key: 'lead', label: 'Orchestrator', slot: s.lead },
    { key: 'simple', label: 'Simple subagent tasks', slot: s.simple },
    { key: 'standard', label: 'Standard subagent tasks', slot: s.standard },
    { key: 'complex', label: 'Complex subagent tasks', slot: s.complex },
  ];
}

/** What removing a custom model loses: its key, and every preset slot that points at it. */
function removeWarning(m: CustomModel, presets: FocusPreset[], inVault: boolean): string {
  const ref = `${CUSTOM_PREFIX}${m.id}`;
  const using = presets.filter((p) => slotsOf(p.strategy).some(({ slot }) => slot.model === ref)).map((p) => p.name);
  const parts: string[] = [];
  if (m.hasKey) parts.push(`Its API key is deleted from ${inVault ? 'the vault' : 'your keychain'} and cannot be recovered.`);
  if (using.length) parts.push(`${using.join(', ')} ${using.length === 1 ? 'uses' : 'use'} it and cannot spawn agents until you pick another model.`);
  parts.push('Sessions started with it can no longer be resumed.');
  return parts.join(' ');
}

/** Switch strategy kind, keeping the models already chosen where they map. */
function withKind(s: ModelStrategy, kind: ModelStrategy['kind']): ModelStrategy {
  const lead = s.lead;
  const sub = s.kind === 'subagent-model' ? s.subagents : s.kind === 'routed' ? s.standard : { model: 'sonnet', effort: 'medium' as const };
  if (kind === 'single') return { kind, lead };
  if (kind === 'subagent-model') return { kind, lead, subagents: sub };
  const r = s.kind === 'routed' ? s : null;
  return { kind, lead, simple: r?.simple ?? { model: 'haiku', effort: 'low' }, standard: r?.standard ?? sub, complex: r?.complex ?? { model: 'opus', effort: 'high' } };
}

function strategyEqual(a: ModelStrategy, b: ModelStrategy): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Claude Code's models: focus presets, versions and your models. `embedded`: shown as a tab of Settings › Claude Code. */
export function ModelsSection({ settings, builtIns, embedded = false }: { settings: Settings; builtIns: FocusPreset[] | null; embedded?: boolean }) {
  const presets = settings.models.presets;
  const [editId, setEditId] = useState(settings.models.defaultPresetId !== 'custom' && presets.some((p) => p.id === settings.models.defaultPresetId) ? settings.models.defaultPresetId : (presets[0]?.id ?? 'balanced'));
  const preset = presets.find((p) => p.id === editId) ?? presets[0];
  const customs = settings.models.custom;
  const cli = useCli((s) => s.info);

  const modelName = (m: string) => {
    if (m.startsWith(CUSTOM_PREFIX)) return customs.find((c) => c.id === m.slice(CUSTOM_PREFIX.length))?.name ?? m;
    return FAMILY_LABEL[m.toLowerCase()] ?? m;
  };
  const isEdited = (p: FocusPreset) => {
    const b = builtIns?.find((x) => x.id === p.id);
    return Boolean(b && !strategyEqual(b.strategy, p.strategy));
  };
  const savePreset = (next: FocusPreset) => void savePatch({ models: { presets: presets.map((p) => (p.id === next.id ? next : p)) } });
  const setStrategy = (s: ModelStrategy) => preset && savePreset({ ...preset, strategy: s });
  const setSlot = (key: SlotKey, patch: Partial<ModelSlot>) => {
    if (!preset) return;
    const s = preset.strategy as Record<string, unknown> & ModelStrategy;
    setStrategy({ ...s, [key]: { ...(s[key] as ModelSlot), ...patch } } as ModelStrategy);
  };

  const me = (slot: ModelSlot) => `${modelName(slot.model)} (${EFFORT_LABEL[slot.effort ?? 'medium']})`;
  const summary = preset
    ? `${preset.name}: ${
        preset.strategy.kind === 'single'
          ? `${me(preset.strategy.lead)} for everything`
          : preset.strategy.kind === 'subagent-model'
            ? `orchestrator ${me(preset.strategy.lead)}, subagents ${me(preset.strategy.subagents)}`
            : `orchestrator ${me(preset.strategy.lead)}, subagents routed ${me(preset.strategy.simple)} / ${me(preset.strategy.standard)} / ${me(preset.strategy.complex)}`
      }`
    : '';

  const modelOptions = [
    ...MODEL_FAMILIES.map((f) => ({ value: f as string, label: FAMILY_LABEL[f]! })),
    ...customs.map((c) => ({ value: `${CUSTOM_PREFIX}${c.id}`, label: c.name })),
  ];

  // Subagents can't be routed to another endpoint by the CLI, so your models are offered for the lead slot only.
  const familyOptions = modelOptions.filter((o) => !o.value.startsWith(CUSTOM_PREFIX));

  const defaultOptions = [
    ...presets.map((p) => ({ value: p.id, label: p.name })),
    { value: 'custom', label: 'Custom (last used)' },
  ];

  return (
    <>
      {embedded ? <Sec>Focus presets</Sec> : <H1>Models</H1>}
      <Rd>Edit what each focus preset does. Spawn agent uses these for Claude Code agents, and you can still override them per agent under Advanced.</Rd>

      <Row title="Default focus" desc="Preselected when you spawn an agent.">
        {() => (
          <SegmentedControl
            label="Default focus"
            variant="inset"
            size={28}
            options={defaultOptions}
            value={settings.models.defaultPresetId}
            onChange={(v) => void savePatch({ models: { defaultPresetId: v } })}
          />
        )}
      </Row>

      <Sec>Presets</Sec>
      <Tabs
        className="mt-2.5"
        label="Preset"
        idPrefix="preset"
        variant="pill"
        value={preset?.id ?? ''}
        onChange={setEditId}
        tabs={presets.map((p) => ({
          id: p.id,
          label: (
            <>
              {p.name}
              {isEdited(p) && <span className="text-[11px] text-warn">edited</span>}
            </>
          ),
        }))}
      />

      {preset && (
        <div role="tabpanel" id={`preset-panel-${preset.id}`} aria-labelledby={`preset-tab-${preset.id}`} className="flex flex-col gap-3.5 mt-3 p-4 phone:p-3 rounded-xl border border-line-2 bg-panel">
          <div className="flex items-center gap-2.5 flex-wrap">
            <span className="flex-1 phone:basis-full text-[12.5px] text-ink-3">{summary}</span>
            {builtIns?.some((b) => b.id === preset.id) && (
              <button
                type="button"
                disabled={!isEdited(preset)}
                onClick={() => {
                  const b = builtIns.find((x) => x.id === preset.id);
                  if (b) savePreset({ ...preset, strategy: structuredClone(b.strategy) });
                }}
                className="h-7 touch:min-h-11 px-2.5 rounded-sm border border-line-3 bg-transparent text-ink-2 text-[12px] hover:bg-raised disabled:opacity-50"
              >
                Reset to default
              </button>
            )}
          </div>
          <div className="flex flex-col gap-2">
            <span id="pstrat" className="text-[12px] font-semibold text-ink-2">
              How agents pick models
            </span>
            <div role="radiogroup" aria-labelledby="pstrat" className="grid grid-cols-3 phone:grid-cols-1 gap-2">
              {STRATEGIES.map((s) => {
                const on = preset.strategy.kind === s.kind;
                return (
                  <button
                    key={s.kind}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => !on && setStrategy(withKind(preset.strategy, s.kind))}
                    className={cn(
                      'flex flex-col gap-[3px] p-2.5 rounded-lg text-left text-ink text-[12.5px] border-[1.5px]',
                      on ? 'border-accent bg-selected-2' : 'border-line-3 bg-transparent hover:bg-raised',
                    )}
                  >
                    <span className="font-semibold">{s.label}</span>
                    <span className="text-[11.5px] text-ink-3 leading-[1.35]">{s.desc}</span>
                  </button>
                );
              })}
            </div>
          </div>
          {/* One grid: the pill groups share a column so the effort selects line up (as on Spawn). On a phone each agent's name, model and effort stand below each other. */}
          <div className="grid grid-cols-[170px_max-content_max-content] phone:grid-cols-1 items-center gap-x-2.5 gap-y-2 phone:gap-y-4">
            {slotsOf(preset.strategy).map(({ key, label, slot }) => (
              <div key={key} role="group" aria-label={label} className="grid grid-cols-subgrid phone:grid-cols-1 col-span-3 phone:col-span-1 items-center justify-items-start phone:gap-y-1.5">
                <span className="text-[12.5px] phone:font-semibold text-ink-2">{label}</span>
                <Pills label={`${label} model`} options={key === 'lead' ? modelOptions : familyOptions} value={slot.model.toLowerCase().startsWith(CUSTOM_PREFIX) ? slot.model : slot.model.toLowerCase()} onChange={(m) => setSlot(key, { model: m })} />
                <select aria-label={`${label} effort`} className={EFFORT_SELECT} value={slot.effort ?? 'medium'} onChange={(e) => setSlot(key, { effort: e.target.value as Effort })}>
                  {EFFORTS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
        </div>
      )}
      <Rd className="mt-2.5">Changes apply to agents you spawn from now on. Running agents keep their models.</Rd>

      <Sec>Model versions</Sec>
      <Rd className="mt-1.5">
        Presets and Spawn refer to a model family. Pick which version each family means. "Latest" passes the family name to the Claude Code CLI, which picks the model. Pinning keeps a version fixed. The versions listed are the ones this oIDE release knows.
      </Rd>
      {MODEL_FAMILIES.map((fam) => {
        const v = settings.models.versions[fam] ?? 'latest';
        const list = KNOWN_MODEL_VERSIONS[fam];
        const desc = v === 'latest' ? <LatestDesc family={fam} cli={cli} /> : <span className="font-mono text-[11.5px]">uses {resolveModel(fam, settings.models.versions)}</span>;
        return (
          <Row key={fam} title={FAMILY_LABEL[fam]} desc={desc}>
            {({ titleId }) => (
              <select
                aria-label={`${FAMILY_LABEL[fam]} version`}
                aria-describedby={titleId}
                className={cn(inp, 'w-[220px]', fullOnPhone)}
                value={v}
                onChange={(e) => void savePatch({ models: { versions: { [fam]: e.target.value } } })}
              >
                <option value="latest">Latest (auto-update)</option>
                {list.map((x) => (
                  <option key={x.version} value={x.version}>
                    {FAMILY_LABEL[fam]} {x.version}
                  </option>
                ))}
              </select>
            )}
          </Row>
        );
      })}

      <YourModels customs={customs} presets={presets} />
    </>
  );
}

/**
 * What a family on Latest runs: the model the CLI last reported for its alias, never one read off oIDE's own list. When
 * that is not the newest version oIDE knows, the CLI is behind; said only while that same CLI version is installed.
 */
function LatestDesc({ family, cli }: { family: ModelFamily; cli: CliInfo | null }) {
  const ran = cli?.latestModels?.[family];
  if (!ran) return <>The CLI picks the newest model it knows. oIDE shows which one after the first agent runs on it.</>;
  const list = KNOWN_MODEL_VERSIONS[family];
  const behind = latestModelState(family, ran) === 'behind' && ran.cliVersion !== undefined && ran.cliVersion === cli?.version;
  const ranVersion = list.find((x) => x.id === baseModelId(ran.id))?.version;
  return (
    <>
      <span className="font-mono text-[11.5px]">
        uses {ran.id} (latest, reported by {ran.cliVersion ? `CLI ${ran.cliVersion}` : 'the CLI'})
      </span>
      {behind && (
        <span className="block mt-[3px] text-warn">
          Claude Code CLI {ran.cliVersion} ran {FAMILY_LABEL[family]} {ranVersion} for Latest. {FAMILY_LABEL[family]} {list[0]!.version} is available: update the CLI.
        </span>
      )}
    </>
  );
}

/* ------------------------------------------------------------------ Your models */

function envLines(m: CustomModel, inVault: boolean): Array<[string, string]> {
  if (m.provider === 'bedrock')
    return [
      ['CLAUDE_CODE_USE_BEDROCK', '1'],
      ['ANTHROPIC_MODEL', m.model],
      ['AWS_REGION', m.extraEnv.AWS_REGION ?? '[REGION]'],
    ];
  if (m.provider === 'vertex')
    return [
      ['CLAUDE_CODE_USE_VERTEX', '1'],
      ['ANTHROPIC_MODEL', m.model],
      ['CLOUD_ML_REGION', m.extraEnv.CLOUD_ML_REGION ?? '[REGION]'],
    ];
  return [
    ['ANTHROPIC_BASE_URL', m.baseUrl ?? ''],
    ['ANTHROPIC_MODEL', m.model],
    ['ANTHROPIC_AUTH_TOKEN', m.hasKey ? `•••• from ${inVault ? 'the vault' : 'keychain'}` : '(none)'],
  ];
}

type TestState = { state: 'testing' } | { state: 'done'; ok: boolean; detail: string };

function YourModels({ customs, presets }: { customs: CustomModel[]; presets: FocusPreset[] }) {
  const [form, setForm] = useState<{ open: false } | { open: true; editing?: CustomModel }>({ open: false });
  const [tests, setTests] = useState<Record<string, TestState>>({});
  const [confirmRemove, setConfirmRemove] = useState<CustomModel | null>(null);
  const keyPlaces = useModelKeys();
  const { inVault } = keyPlaces;
  const vaultLocked = useVault((s) => s.status?.state === 'locked');

  const test = async (id: string) => {
    setTests((t) => ({ ...t, [id]: { state: 'testing' } }));
    try {
      const r = await oide.invoke('settings.testCustomModel', { id });
      setTests((t) => ({ ...t, [id]: { state: 'done', ...r } }));
    } catch (err) {
      setTests((t) => ({ ...t, [id]: { state: 'done', ok: false, detail: ipcErrorMessage(err) } }));
    }
  };
  const remove = async (m: CustomModel) => {
    const from = inVault.has(m.id) ? 'the vault' : 'your keychain';
    setConfirmRemove(null);
    try {
      await oide.invoke('settings.deleteCustomModel', { id: m.id });
      toast(`Removed ${m.name}. Its key was deleted from ${from}.`, 'info');
    } catch (err) {
      toast(`Could not remove ${m.name}: ${ipcErrorMessage(err)}`, 'error');
    }
  };

  return (
    <>
      <div className="flex items-center gap-2.5 mt-[22px]">
        <h2 className="m-0 flex-1 text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3">Your models</h2>
        <button type="button" className={cn(outlineBtn, 'rounded-md')} onClick={() => setForm({ open: true })} aria-expanded={form.open && !form.editing}>
          + Add model
        </button>
      </div>
      <Rd className="mt-1.5">
        Run agents on a local model or a provider outside Anthropic. oIDE starts that agent's CLI with the endpoint's environment variables. Models must support tool use to work well as agents.
      </Rd>

      <ul className="list-none m-0 p-0 flex flex-col gap-2 mt-3" aria-label="Your models">
        {customs.map((m) => {
          const t = tests[m.id];
          const status = !t ? { text: 'Not tested', cls: 'text-ink-3' } : t.state === 'testing' ? { text: 'Testing…', cls: 'text-ink-3' } : t.ok ? { text: 'Connected', cls: 'text-ok' } : { text: `Failed: ${t.detail}`, cls: 'text-bad' };
          return (
            <li key={m.id} className="flex flex-col gap-2 px-3.5 py-3 rounded-lg border border-line-2 bg-card">
              <div className="flex items-center gap-2.5 flex-wrap">
                <span className="font-semibold">{m.name}</span>
                <span className="px-2 py-0.5 rounded-sm bg-selected text-[11.5px] text-ink-2">{PROVIDER_LABEL[m.provider]}</span>
                <span className={cn('text-[12px]', status.cls)} role="status" title={t?.state === 'done' ? t.detail : undefined}>
                  {status.text}
                </span>
                {m.hasKey && <span className="text-[12px] text-ink-3">{inVault.has(m.id) && vaultLocked ? 'Key stored in the locked vault' : 'Key stored'}</span>}
                <div className="flex-1 phone:hidden" />
                <button type="button" className="h-7 touch:min-h-11 px-2.5 rounded-sm border border-line-3 bg-transparent text-ink text-[12px] hover:bg-raised" onClick={() => void test(m.id)}>
                  Test connection
                </button>
                <button type="button" className="h-7 touch:min-h-11 px-2.5 rounded-sm border-0 bg-transparent text-ink-3 text-[12px] hover:text-ink" onClick={() => setForm({ open: true, editing: m })} aria-label={`Edit ${m.name}`}>
                  Edit
                </button>
                <button type="button" className="h-7 touch:min-h-11 px-2.5 rounded-sm border-0 bg-transparent text-ink-3 text-[12px] hover:text-ink" onClick={() => setConfirmRemove(m)} aria-label={`Remove ${m.name}`}>
                  Remove
                </button>
              </div>
              <div className="font-mono text-[11.5px] leading-[1.7] text-ink-3 px-2.5 py-2 rounded-md bg-chrome phone:wrap-anywhere">
                {envLines(m, inVault.has(m.id)).map(([k, v]) => (
                  <div key={k}>
                    {k}=<span className="text-ink-2">{v}</span>
                  </div>
                ))}
              </div>
            </li>
          );
        })}
      </ul>

      {form.open && <CustomModelForm key={form.editing?.id ?? 'new'} editing={form.editing} keyPlaces={keyPlaces} onClose={() => setForm({ open: false })} />}
      <Rd className="mt-2.5">Your models show up next to Haiku, Sonnet, Opus and Fable in presets and in Spawn agent.</Rd>

      <Dialog
        open={Boolean(confirmRemove)}
        onClose={() => setConfirmRemove(null)}
        title={`Remove ${confirmRemove?.name ?? ''}?`}
        description={confirmRemove ? removeWarning(confirmRemove, presets, inVault.has(confirmRemove.id)) : undefined}
        footer={
          <>
            <Button size={32} onClick={() => setConfirmRemove(null)}>
              Cancel
            </Button>
            <Button size={32} variant="danger" onClick={() => confirmRemove && void remove(confirmRemove)}>
              Remove
            </Button>
          </>
        }
      />
    </>
  );
}
