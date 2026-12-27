/**
 * Model and effort selects of a running or queued agent (`agents.setModel`): the artifact agent panel and
 * Focus's queued card. Antigravity and Codex agents get one select of their CLI's models (agy's slug
 * carries the thinking level); a Claude agent on a model outside the known families (a custom model) shows its name only.
 */
import { AGY_DEFAULT_MODEL as AGY_DEFAULT, CODEX_DEFAULT_MODEL, MODEL_FAMILIES, type AgentProvider, type Effort, type ModelSlot } from '@oide/protocol';
import { EFFORTS, availableEfforts, defaultModelFor, familyOf } from '../screens/Spawn/spawnModel';
import { useAgy } from '../stores/agy';
import { useCli } from '../stores/cli';
import { useCodex } from '../stores/codex';
import { useSettings } from '../stores/settings';

export const SELECT = 'h-7 touch:min-h-11 max-w-full px-1.5 rounded-md border border-line-3 bg-chrome text-ink text-[12px] outline-none focus:border-accent disabled:opacity-50';
export const MODEL_HINT = 'Model and effort apply from the next message.';

export function ModelPickers({
  slot,
  onChange,
  disabled,
  hintId,
  provider = 'claude',
  started = false,
  hint = MODEL_HINT,
}: {
  slot: ModelSlot;
  onChange: (slot: ModelSlot) => void;
  disabled?: boolean;
  hintId: string;
  provider?: AgentProvider;
  /** The agent's session started: an Antigravity session or Codex thread cannot go back to its CLI's default model. */
  started?: boolean;
  /** Tooltip on the selects. */
  hint?: string;
}) {
  const versions = useSettings((s) => s.settings?.models.versions);
  const cli = useCli((s) => s.info);
  const agyModels = useAgy((s) => s.info?.models);
  const codexModels = useCodex((s) => s.info?.models);
  const efforts = availableEfforts(cli);
  const fam = familyOf(slot.model);
  // Codex (ADR 0040): one Codex model slug.
  if (provider === 'codex') {
    const models = codexModels ?? [];
    return (
      <select aria-label="Model" aria-describedby={hintId} title={hint} value={slot.model} disabled={disabled} onChange={(e) => onChange({ model: e.target.value })} className={SELECT}>
        {/* A thread Codex started keeps its model: it cannot go back to Codex's default (the supervisor refuses). */}
        {(!started || slot.model === CODEX_DEFAULT_MODEL) && <option value={CODEX_DEFAULT_MODEL}>Codex’s default</option>}
        {slot.model !== CODEX_DEFAULT_MODEL && !models.some((m) => m.id === slot.model) && <option value={slot.model}>{slot.model}</option>}
        {models.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
      </select>
    );
  }
  // Antigravity (ADR 0030): one agy model slug, which carries the thinking level.
  if (provider === 'antigravity') {
    const models = agyModels ?? [];
    return (
      <select aria-label="Model" aria-describedby={hintId} title={hint} value={slot.model} disabled={disabled} onChange={(e) => onChange({ model: e.target.value })} className={SELECT}>
        {/* A session agy started keeps its model: it cannot go back to agy's default (the supervisor refuses). */}
        {(!started || slot.model === AGY_DEFAULT) && <option value={AGY_DEFAULT}>Antigravity’s default</option>}
        {slot.model !== AGY_DEFAULT && !models.some((m) => m.id === slot.model) && <option value={slot.model}>{slot.model}</option>}
        {models.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
      </select>
    );
  }
  if (!fam)
    return (
      <span className="text-[12px] text-ink-3 truncate" title={`Model: ${slot.model}`}>
        {slot.model}
      </span>
    );
  return (
    <>
      <select
        aria-label="Model"
        aria-describedby={hintId}
        title={hint}
        value={fam}
        disabled={disabled}
        onChange={(e) => {
          const next = familyOf(e.target.value);
          if (next) onChange({ ...slot, model: defaultModelFor(next, versions) });
        }}
        className={SELECT}
      >
        {MODEL_FAMILIES.map((f) => (
          <option key={f} value={f}>
            {f[0]!.toUpperCase() + f.slice(1)}
          </option>
        ))}
      </select>
      {efforts.length > 0 && (
        <select
          aria-label="Effort"
          aria-describedby={hintId}
          title={hint}
          value={slot.effort ?? ''}
          disabled={disabled}
          onChange={(e) => onChange({ ...slot, effort: (e.target.value || undefined) as Effort | undefined })}
          className={SELECT}
        >
          {!slot.effort && <option value="">Effort: Default</option>}
          {EFFORTS.filter((x) => efforts.includes(x.value)).map((x) => (
            <option key={x.value} value={x.value}>
              {x.label}
            </option>
          ))}
        </select>
      )}
    </>
  );
}
