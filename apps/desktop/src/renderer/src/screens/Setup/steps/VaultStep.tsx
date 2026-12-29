import { StepIntro } from '../StepIntro';

/** Step 5 of setup: what the Vault is for, and making one. */
export default function VaultStep() {
  return <StepIntro title="Give agents credentials safely">Agents sometimes need a token, a login or an SSH key. Keep them in the Vault, encrypted on this computer, instead of pasting them into a chat. An agent can read an entry’s name and your note, never its value.</StepIntro>;
}
