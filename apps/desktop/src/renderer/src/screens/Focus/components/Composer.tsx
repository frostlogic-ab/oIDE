import { useCallback, useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type KeyboardEvent, type Ref } from 'react';
import { MESSAGE_ARTIFACT_LIMIT, type ArtifactMeta, type UserMessage } from '@oide/protocol';
import { Chip, Icon } from '@oide/ui';
import { AttachFileButton, AttachmentTray, SketchButton, useAttachments } from '../../../components/Attachments';
import { SlashMenu, useSlashMenu } from '../../../components/SlashMenu';
import { OnceTip } from '../../../components/OnceTip';
import { ArtifactPicker } from '../../../components/ArtifactPicker';
import { ipcErrorMessage, modEnterLabel, oide } from '../../../lib/bridge';
import { insertText } from '../../../lib/slash';
import { isImeComposing } from '../../../lib/ime';
import { toast } from '../../../stores/ui';
import { useAgent, useAgents } from '../../../stores/agents';
import { isGateRunning } from '../../Review/verification';
import { composeMessage } from '../model/focus';
import { getDraft, onDraftChange, setDraft } from '../composerDrafts';

export interface ComposerHandle {
  /** To the message field, or to the box that says why it cannot take messages. */
  focus(): void;
}

export interface ComposerProps {
  ref?: Ref<ComposerHandle>;
  agentId: string;
  projectId: string;
  placeholder: string;
  /** Slash commands the CLI supports (without "/"). */
  commands: readonly string[];
  /** When viewing a subagent: messages still go to the lead, about this subagent. */
  subagentName?: string;
  /** Why it cannot take messages now (queued, archived); shown in the field, which is then disabled. */
  disabledReason?: string;
  onCompact(): void;
  /** Shift+Tab in the composer switches the permission mode, as in the CLI. */
  onCycleMode?(): void;
  /** Called after a message went out (the Artifacts agent panel counts them for telemetry). */
  onSent?(message: UserMessage): void;
  /**
   * A narrow host (the Artifacts agent panel): the text gets the full width and Attach file, Sketch,
   * Attach artifact (icon only) and Send sit on a row beneath it.
   */
  compact?: boolean;
}

/**
 * The compact composer's layout (a narrow host): the text takes a full-width row of its own and the
 * "Message tools" row sits beneath it, Send at its right end. The Artifacts agent panel's new-agent
 * composer (StartAgent) uses the same classes so the two cannot drift apart.
 */
export const COMPACT_COMPOSER = {
  /** The column holding the text row, then the tools row. */
  rows: 'flex flex-col gap-1',
  /** Added to the textarea. */
  text: 'w-full',
  /** The `role="group" aria-label="Message tools"` row. */
  tools: 'flex items-center gap-2',
  /** Added to the Send button: pushes it to the right end of the tools row. */
  send: 'ml-auto',
} as const;

/**
 * "Steer this agent, or type / for commands". Enter or Ctrl/Cmd+Enter sends, Shift+Enter adds a
 * line. A leading "/" opens the CLI's command list (SlashMenu); picking inserts `/<command> ` and
 * `/compact` asks first (confirm dialog). Screenshots paste in as images, files drop in or come from
 * Attach file; they show as chips and go with the next message. Attach artifact ticks several of
 * `artifacts.list` at once (ArtifactPicker); each shows as a removable chip and they go as one
 * artifact UserMessage, in the order picked. The agent's own artifact (an artifact agent) is not offered.
 */
/** What is left of the composer text once `sent` went out: text typed after it, else what is there. */
export function afterSent(current: string, sent: string): string {
  if (current === sent) return '';
  if (sent !== '' && current.startsWith(sent)) return current.slice(sent.length).replace(/^\s+/, '');
  return current;
}

export function Composer({ ref: handle, agentId, projectId, placeholder, commands, subagentName, disabledReason, onCompact, onCycleMode, onSent, compact }: ComposerProps) {
  // The text belongs to one agent. Switching agents swaps in that agent's saved draft during render
  // (no flash of the previous agent's text); every edit is mirrored into the draft store.
  const [draft, setDraftState] = useState(() => ({ agentId, text: getDraft(agentId) }));
  const text = draft.agentId === agentId ? draft.text : getDraft(agentId);
  if (draft.agentId !== agentId) setDraftState({ agentId, text });
  const agentRef = useRef(agentId);
  agentRef.current = agentId;
  const setText = (next: string) => {
    setDraft(agentId, next);
    setDraftState({ agentId, text: next });
  };
  const [artifacts, setArtifacts] = useState<ArtifactMeta[]>([]);
  const [sending, setSending] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const inputId = useId();
  const pickerId = useId();
  const disabled = !!disabledReason;
  const atts = useAttachments({ disabled });
  const { clear: clearAttachments } = atts;
  useImperativeHandle(handle, () => ({ focus: () => (disabled ? boxRef : ref).current?.focus({ preventScroll: true }) }), [disabled]);
  // A message to an agent whose verification gate is running stops the gate (ADR 0036): taught once.
  const [gateStoppedFor, setGateStoppedFor] = useState<string | null>(null);
  const verification = useAgent(agentId)?.verification;
  const gateStopped = gateStoppedFor === agentId && !isGateRunning(verification);
  // An artifact agent already has its own artifact: the picker does not offer it.
  const ownArtifactId = useAgent(agentId)?.artifactId;
  const excludeIds = useMemo(() => [...artifacts.map((a) => a.id), ...(ownArtifactId ? [ownArtifactId] : [])], [artifacts, ownArtifactId]);

  const menu = useSlashMenu({
    text,
    commands,
    onPick: (item) => {
      if (item.name === 'compact') {
        setText('');
        onCompact();
        return;
      }
      setText(insertText(item));
      ref.current?.focus();
    },
  });

  // A send started by an earlier mount of this composer finished: show what it left.
  useEffect(
    () =>
      onDraftChange((id, next) => {
        if (id === agentRef.current) setDraftState({ agentId: id, text: next });
      }),
    [],
  );

  // The text comes back per agent (above); the picked artifacts and attachments are not kept.
  useEffect(() => {
    setArtifacts([]);
    clearAttachments();
  }, [agentId, clearAttachments]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(160, el.scrollHeight)}px`;
  }, [text]);

  /** Esc or a pick hands focus back to the trigger; an outside click leaves it where the user clicked. */
  const closePicker = useCallback((restoreFocus: boolean) => {
    setPickerOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  const send = async () => {
    if (sending || disabled || atts.busy) return;
    const intent = composeMessage({ text, artifactIds: artifacts.map((a) => a.id), subagentName, commands, attachments: atts.attachments });
    if (intent.kind === 'none') return;
    if (intent.kind === 'compact') {
      setText('');
      onCompact();
      return;
    }
    setSending(true);
    const stopsGate = isGateRunning(useAgents.getState().byId[agentId]?.verification);
    try {
      await oide.invoke('agents.send', { agentId, message: intent.message });
      onSent?.(intent.message);
      if (stopsGate) setGateStoppedFor(agentId);
      // The sent text goes; anything typed after it while the send was in flight stays (without the
      // sent part, so Enter does not send it again). If the user has switched agents meanwhile, the
      // visible composer belongs to someone else: only that agent's stored draft changes.
      const rest = afterSent(getDraft(agentId), text);
      // Notify: a Composer mounted again for this agent while the send was in flight shows the rest too.
      setDraft(agentId, rest, true);
      if (agentRef.current === agentId) {
        setDraftState({ agentId, text: rest });
        setArtifacts([]);
        atts.clear();
      }
    } catch (err) {
      toast(ipcErrorMessage(err), 'error');
    } finally {
      setSending(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeComposing(e)) return;
    if (menu.onKeyDown(e)) return;
    if (e.key === 'Tab' && e.shiftKey && onCycleMode) {
      e.preventDefault();
      onCycleMode();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  };

  const canSend = !disabled && !sending && !atts.busy && (text.trim() !== '' || artifacts.length > 0 || atts.items.length > 0);

  return (
    <div className="relative" {...atts.dropProps}>
      <SlashMenu menu={menu} />
      {/* Focus only: the Artifacts agent panel's narrow composer has its own context. */}
      <OnceTip id="focus.composer" anchorRef={boxRef} when={!compact && !disabled} placement="top" closeOnAnchorClick={false} title="Talk to the agent">
        Write to the agent here. Type / for the CLI's commands, paste or drop files to attach them, and use Attach
        artifact to hand it designs and docs.
      </OnceTip>
      <OnceTip id="wall.gate-cancelled" anchorRef={boxRef} when={!compact && gateStopped} placement="top" closeOnAnchorClick={false} title="Checks stopped">
        Your message stopped the checks. They run again when the agent submits.
      </OnceTip>
      {pickerOpen && (
        <ArtifactPicker
          id={pickerId}
          projectId={projectId}
          triggerRef={triggerRef}
          exclude={excludeIds}
          max={MESSAGE_ARTIFACT_LIMIT - artifacts.length}
          onPick={(list) => {
            setArtifacts((prev) => [...prev, ...list.filter((a) => !prev.some((p) => p.id === a.id))]);
            setPickerOpen(false);
            ref.current?.focus();
          }}
          onClose={closePicker}
        />
      )}
      <div
        ref={boxRef}
        {...(disabled ? { role: 'group', 'aria-label': disabledReason, tabIndex: -1 } : {})}
        className={`flex flex-col gap-2 py-2 pr-2 pl-3.5 border bg-card rounded-xl outline-none ${atts.dragging ? 'border-accent' : disabled ? 'border-line-2' : 'border-line-3'}`}
      >
        {/* A draft hides the placeholder, which says it otherwise. */}
        {disabled && text && <span className="text-[12px] text-ink-3">{disabledReason}</span>}
        <AttachmentTray state={atts} className="pr-1.5" />
        {artifacts.length > 0 && (
          // The chips wrap; past two lines the row scrolls.
          <ul aria-label="Attached artifacts" className="flex flex-wrap gap-1.5 max-h-[58px] overflow-y-auto pr-1.5 m-0 p-0 list-none">
            {artifacts.map((a) => (
              <li key={a.id} className="max-w-full min-w-0">
                <Chip icon="artifacts" onRemove={() => setArtifacts((prev) => prev.filter((p) => p.id !== a.id))} removeLabel={`Remove ${a.title}`} className="max-w-full">
                  <span className="truncate max-w-[220px]">{a.title}</span>
                </Chip>
              </li>
            ))}
          </ul>
        )}
        {/* Focus: one row, the text then the controls. Compact (a narrow panel): the text takes the
            whole width and the controls sit on a row beneath it, Send at its right end. */}
        <div className={compact ? COMPACT_COMPOSER.rows : 'flex items-center gap-2'}>
          <label htmlFor={inputId} className="sr-only">
            {subagentName ? `Message the lead agent about ${subagentName}` : 'Message this agent'}
          </label>
          <textarea
            ref={ref}
            data-transcript-find=""
            id={inputId}
            rows={1}
            value={text}
            disabled={disabled}
            placeholder={atts.dragging ? 'Drop to attach' : (disabledReason ?? placeholder)}
            {...menu.inputProps}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
            onPaste={atts.onPaste}
            className={`${compact ? COMPACT_COMPOSER.text : 'flex-1'} min-w-0 resize-none border-0 outline-none bg-transparent text-ink text-[13.5px] leading-[20px] py-[5px] placeholder:text-ink-3 focus-visible:outline-none`}
          />
          <div role={compact ? 'group' : undefined} aria-label={compact ? 'Message tools' : undefined} className={compact ? COMPACT_COMPOSER.tools : 'contents'}>
            <AttachFileButton state={atts} disabled={disabled} />
            <SketchButton state={atts} surface="focus" disabled={disabled} />
            <button
              ref={triggerRef}
              type="button"
              aria-haspopup="dialog"
              aria-expanded={pickerOpen}
              aria-controls={pickerOpen ? pickerId : undefined}
              disabled={disabled}
              onClick={() => setPickerOpen((o) => !o)}
              aria-label={compact ? 'Attach artifact' : undefined}
              title={compact ? 'Attach artifact' : undefined}
              className={`h-[30px] shrink-0 rounded-[7px] border border-line-3 bg-transparent text-ink-2 text-[12px] flex items-center gap-[5px] hover:bg-raised disabled:opacity-50 ${compact ? 'w-[30px] justify-center' : 'px-2.5'}`}
            >
              <Icon name="artifacts" size={14} />
              {!compact && 'Attach artifact'}
            </button>
            <button
              type="button"
              aria-label={sending ? 'Sending' : 'Send'}
              title={`Send (Enter or ${modEnterLabel()})`}
              disabled={!canSend}
              onClick={() => void send()}
              className={`${compact ? `${COMPACT_COMPOSER.send} ` : ''}w-8 h-8 shrink-0 rounded-md border-0 bg-accent text-on-accent flex items-center justify-center hover:brightness-110 disabled:opacity-50`}
            >
              <Icon name="arrow-up" size={18} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
