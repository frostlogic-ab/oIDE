/**
 * Ask the agent, before anything is sent (the Design panel's requests and the Styles tab's Make a
 * variable alike): the generated request in an editable box, where it goes (the artifact's selected
 * conversation, or a new agent), then Send, or Add to Feedback to send it later with the comments.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, TextArea } from '@oide/ui';
import { isImeComposing } from '../../lib/ime';
import { useAgents } from '../../stores/agents';
import { useArtifactFeedback } from './feedbackStore';
import { artifactAgentOf } from './model';

export interface AskAgentFormProps {
  artifactId: string;
  /** The generated request (the box starts with it). */
  initial: string;
  busy?: boolean;
  /** Said under the box (the requests changed since it opened), with a way to write the message again. */
  note?: string;
  onRebuild?: () => void;
  /** Why it cannot be sent as it is (Send and Add to Feedback wait). */
  stale?: boolean;
  onSend: (text: string) => void;
  onQueue: (text: string) => void;
  onCancel: () => void;
}

/** At most this much text goes in one request. */
const MAX_REQUEST = 8000;

export function AskAgentForm({ artifactId, initial, busy = false, note, onRebuild, stale = false, onSend, onQueue, onCancel }: AskAgentFormProps) {
  const [text, setText] = useState(initial.slice(0, MAX_REQUEST));
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => box.current?.focus(), []);
  const byId = useAgents((s) => s.byId);
  const conversation = useArtifactFeedback((s) => s.conversation[artifactId]);
  const target = useMemo(() => artifactAgentOf(Object.values(byId), artifactId, conversation).selected, [byId, artifactId, conversation]);
  const ready = text.trim().length > 0 && !busy && !stale;
  return (
    <div
      role="group"
      aria-label="Ask the agent"
      className="flex flex-col gap-2 p-2 rounded-md border border-line-3 bg-panel"
      onKeyDown={(e) => {
        if (isImeComposing(e)) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && ready) {
          e.preventDefault();
          e.stopPropagation();
          onSend(text.trim());
        }
      }}
    >
      <TextArea
        ref={box}
        label="Request for the agent"
        rows={4}
        resizable
        maxLength={MAX_REQUEST}
        value={text}
        onChange={(e) => setText(e.target.value)}
        className="text-[12px] leading-[1.45]"
        hint={target ? `Send goes to ${target.title}. Add to Feedback keeps it with your comments, to send later.` : 'Send starts a new agent for this design. Add to Feedback keeps it with your comments, to send later.'}
      />
      {note && (
        <div className="flex items-start gap-1.5">
          <p role="note" className="m-0 flex-1 text-[11.5px] leading-[1.45] text-warn">
            {note}
          </p>
          {onRebuild && (
            <Button size={28} variant="ghost" onClick={onRebuild}>
              Rebuild the message
            </Button>
          )}
        </div>
      )}
      <div className="flex items-center justify-end gap-1.5 flex-wrap">
        <Button size={28} variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button size={28} disabled={!ready} onClick={() => onQueue(text.trim())}>
          Add to Feedback
        </Button>
        <Button size={28} variant="primary" disabled={!ready} onClick={() => onSend(text.trim())}>
          {busy ? 'Sending…' : 'Send'}
        </Button>
      </div>
    </div>
  );
}
