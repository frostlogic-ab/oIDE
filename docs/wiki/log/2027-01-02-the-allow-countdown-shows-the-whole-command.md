## [2027-01-02] build | The Allow countdown shows the whole command

When the orchestrator allows a prompt, the person decides by the countdown. It had only the request's summary, one line cut at
120 characters, so "uptime #" with `sudo rm -rf /srv/data` on the next line read as one harmless line, and the end of a long
command was missing.

- The `confirm` event of a Bash, PowerShell, `run_command` or `vault_ssh` prompt also has `command`, all of it with its line
  breaks. The pill shows it in a box that scrolls, with hidden characters written out. No length limit.
- `prompts_list` has `command` too, up to 20,000 characters, and says how many it leaves out.
- One function decides what "all of it" is (`wholeCommand`, `packages/protocol/src/tool-summary.ts`); Focus and the Wall take
  the text for `vault_ssh` from the same place.
- Unchanged: the label, what the voice says (the short line only), every other prompt and every IPC command.

Pages: [orchestrator](../pages/orchestrator.md#voice-approvals-mainservicesorchestrator-approvalsts),
[vault-ssh](../pages/vault-ssh.md#for-a-planning-agent-vault_ssh).
