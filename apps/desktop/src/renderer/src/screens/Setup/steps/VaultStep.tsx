import type { ReactNode, Ref } from 'react';
import type { VaultStatus } from '@oide/protocol';
import { Button, Icon, SectionLabel, buttonClass, cn, type IconName } from '@oide/ui';
import { navigate } from '../../../stores/router';
import { openVaultDialog, useVault } from '../../../stores/vault';
import { ASK_ACTIONS, ASK_FRAME, ASK_TITLE } from '../../Focus/components/askFrame';
import { NeedsHttps, StateText } from '../../Vault/parts';
import { useStateFocus } from '../../Vault/stateFocus';
import { StepIntro } from '../StepIntro';

/** Step 5 of setup: what the Vault is for, and making one. */
export default function VaultStep() {
  const status = useVault((s) => s.status);
  const stateRef = useStateFocus(status?.state);
  return (
    <>
      <StepIntro title="Give agents credentials safely">Agents sometimes need a token, a login or an SSH key. Keep them in the Vault, encrypted on this computer, instead of pasting them into a chat. An agent can read an entry’s name and your note, never its value.</StepIntro>
      <SectionLabel as="h2" className="mt-6">
        What you see when an agent needs one
      </SectionLabel>
      <ExampleRequest />
      {/* A new card for each state: with the button of the last one gone, the words that say the state take the focus. */}
      {status && (status.refused ? <NeedsHttps className="mt-5" /> : <VaultState key={status.state} status={status} stateRef={stateRef} />)}
      {status?.state === 'none' && (
        <p className="m-0 mt-3 text-[12.5px] leading-[1.45] text-ink-3">Agents work without a vault. You can create it the first time you have something to put in.</p>
      )}
    </>
  );
}

/** The buttons of the real card (Focus/components/VaultCard.tsx), in its order. `last`: under the others on a phone. */
const ANSWERS = [
  { label: 'Allow once', variant: 'warn' },
  { label: 'This session', variant: 'warn-outline', last: true },
  { label: 'Always…', variant: 'warn-outline', last: true },
  { label: 'Deny', variant: 'warn-outline' },
] as const;

/** A picture of the request an agent makes: nothing in it can be pressed or focused, and a screen reader gets one sentence. */
function ExampleRequest() {
  return (
    <>
      <p className="sr-only">Example: an agent wants to use “npm publish token” to run npm publish --access public, and you answer with Allow once, This session, Always or Deny.</p>
      <div aria-hidden="true" data-testid="vault-example" className={cn(ASK_FRAME.warn, 'mt-2 select-none pointer-events-none')}>
        <span className={cn(ASK_TITLE, 'flex items-center gap-2')}>
          <Icon name="key" size={15} className="text-warn shrink-0" />
          <span className="min-w-0">
            Wants to use <span className="text-warn">npm publish token</span>
          </span>
        </span>
        <span className="font-mono text-[12px] text-ink-code wrap-anywhere">npm publish --access public</span>
        <div className={cn(ASK_ACTIONS, 'phone:grid phone:grid-cols-2')}>
          {ANSWERS.map((a) => (
            <span key={a.label} className={buttonClass(a.variant, 32, 'last' in a ? 'phone:order-last' : undefined)}>
              {a.label}
            </span>
          ))}
        </div>
      </div>
    </>
  );
}

/** Whether there is a vault, and the one thing to do next. */
function VaultState({ status, stateRef }: { status: VaultStatus; stateRef: Ref<HTMLElement> }) {
  switch (status.state) {
    case 'none':
      return (
        <StateCard
          icon="key"
          title={<StateText ref={stateRef}>No vault yet</StateText>}
          text="You choose a passphrase and enter it after every restart of oIDE."
          action={
            <Button size={32} variant="primary" onClick={() => openVaultDialog('create')}>
              Create vault…
            </Button>
          }
        />
      );
    case 'locked':
      return (
        <StateCard
          icon="lock"
          title={<StateText ref={stateRef}>Your vault is locked</StateText>}
          text="It asks for your passphrase after every restart of oIDE."
          action={
            <Button size={32} variant="primary" onClick={() => openVaultDialog('unlock')}>
              Unlock
            </Button>
          }
        />
      );
    case 'unlocked':
      return (
        <StateCard
          icon="lock"
          ready
          title={<StateText ref={stateRef}>Your vault is ready</StateText>}
          text="It stays open until oIDE restarts, then asks for your passphrase."
          action={
            <Button size={32} icon="plus" onClick={() => navigate('vault', { add: true })}>
              Add entry
            </Button>
          }
        />
      );
  }
}

function StateCard({ icon, ready, title, text, action }: { icon: IconName; ready?: boolean; title: ReactNode; text: string; action: ReactNode }) {
  return (
    <div className="mt-5 flex items-center gap-3 px-4 py-3.5 rounded-lg border border-line-2 bg-card text-[13px]">
      <Icon name={icon} size={18} className={cn('shrink-0', ready ? 'text-ok' : 'text-ink-3')} />
      <span className="flex-1 min-w-0 flex flex-col gap-1">
        {title}
        <span className="text-[12.5px] leading-[1.45] text-ink-3">{text}</span>
      </span>
      <span className="shrink-0">{action}</span>
    </div>
  );
}
