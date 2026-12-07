## [2026-12-07] build | macOS e2e: consent dialog scrolls, gate checks ignore runner CPU, CI ok rejects abandoned jobs

Three things kept the E2E (macos-latest) job red or hid it, none caused by window size or page capture:

- `telemetry.spec.ts` failed on every macOS run: the runner's window is about 1100×668, and with
  "What's included" open the first-run question grew past it, so "No thanks" sat outside the viewport.
  The question's body now scrolls inside the dialog's max height; the two answers always stay on screen
  (a 13" laptop had the same problem). See [telemetry](../pages/telemetry.md).
- `verification-gate.spec.ts` failed now and then in `checking`: the second round's gate run sat in
  "Checks: waiting for the machine" because the busy 3-core runner kept the CPU over the threshold. E2E
  launches now set `OIDE_E2E_CPU_LOAD=0` (unpackaged builds only), fed to the existing `cpuLoad` seam. See
  [testing](../pages/testing.md) and [verification](../pages/verification.md).
- `CI ok` passed with an E2E job that no runner picked up: such a matrix result is `abandoned`, which the
  gate did not reject. It now passes only `success` and `skipped`. See [packaging](../pages/packaging.md).
