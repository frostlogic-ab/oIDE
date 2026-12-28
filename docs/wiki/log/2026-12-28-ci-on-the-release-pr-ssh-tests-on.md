## [2026-12-28] build | CI on the release PR: SSH tests on macOS and new OpenSSH, e2e in four parts

CI failed on the pull request of release 1.15.0 (#216) on all three systems. The version bump had no part in it: `main` has the same faults.

- **SSH tests on ubuntu and macOS**: `sshd` 9.8 and later shuts out an address after a few refused logins, and these tests are
  refused on purpose. Their `sshd` now runs without that rule.
- **SSH tests on macOS**: there an `ssh` has to be below the agent's CLI, which the tests did not name. Also a fault in the app: a
  revoke could end an `ssh` that is connected to oIDE by a pipe only. `processes.ts` now looks at the path of the socket ([vault-ssh](../pages/vault-ssh.md)).
- **Windows**: `ssh-add` ends its lines with `\r\n`; and a click came before the Agent panel listened to its store ([testing](../pages/testing.md)).
- **E2E** was cut off at 30 minutes after 356 of 473 tests. It now runs in four parts ([packaging](../pages/packaging.md#ci-and-release-workflows)).
  The 117 tests that never ran had a real fault: the hit area of the orchestrator's button lay over the right 3px of the microphone
  button on a phone ([phone](../pages/phone.md#fields-and-buttons)).
- **E2e specs that failed now and then**: `line.spec.ts` had four toasts for three places, `phone-push.spec.ts` asked for a
  notification while Chromium was still showing it, and `expectInReach` measured before the page had followed a new window size.

Not found: why `phone-focus.spec.ts` once failed at its start in CI (it passed on the retry). 132 starts under CI's conditions worked.
