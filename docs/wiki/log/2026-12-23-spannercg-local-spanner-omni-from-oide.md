## [2026-12-23] build | spannercg: local Spanner Omni from oIDE

With the CLI there and no database connected, Settings › Extensions now offers **Use local Spanner Omni**. After a question
that names the licence and says non-production and non-commercial, oIDE downloads the pinned image, runs it in a labelled
container on `127.0.0.1`, connects spannercg, and from then on starts and stops it with oIDE. A connection the person made is
never changed, and a container without oIDE's label is never touched. **Remove local Spanner Omni** deletes it all.
[ADR 0065](../../adr/0065-oide-sets-up-and-runs-spannercg.md) is amended: `spannercg setup` is used after all, but only where
there is no connection or oIDE's own. Host processes also get `DOCKER_HOST`, `DOCKER_CONTEXT` and `DOCKER_CONFIG`.

Tried by hand on Windows 11 with Docker Desktop 4.64.0 (engine 29.2.1) and spannercg 0.1.19, in the real app with the question
answered by `OIDE_E2E_CONFIRM=accept` (`e2e/spannercg-omni-real.spec.ts`): from off to "Local Spanner Omni is running" on port
15010, a clean stop (exit 0) after quitting, a new start with oIDE, a new start after `docker kill`, no new start after a plain
`docker stop`, and Remove. Another Spanner
Omni ran beside it and was untouched. Not tried by hand: the download itself (the image was already there), the native
dialog, macOS, Linux and Podman. No new telemetry event: `builtin_extension_status` covers it.

Pages: [extensions](../pages/extensions.md).
