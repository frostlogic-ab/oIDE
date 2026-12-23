## [2026-12-23] build | SpannerCG: the whole setup is tested end to end and documented for users

Each step of the spannercg setup had its own tests, but nothing protected the whole path, and the user guide said nothing about it.

`apps/desktop/e2e/spannercg.spec.ts` now follows a person through oIDE's window: on in Marketplace, install, index, database, menu, a changed file that is
synced by itself, removal, quit. Two more tests decline every question (no install and no download ran) and let publishing fail until Retry. `npm`,
`docker` and `spannercg` are stand-ins that print the [recordings](../raw/spannercg/README.md) and log their calls; there is no network, container or Google account,
and after each quit no program may be left.

New guide page `docs/site/guide/spannercg.md`: from off to a working index without a terminal, local or Cloud, Spanner Omni's licence limits, what is
installed where, and how to remove it. The privacy page says what leaves the computer. The extension's README now starts with oIDE's own setup.

The changelog is not edited by hand ([release pipeline](../pages/release-pipeline.md)). The earlier spannercg commits have no `feat:` title, so release-please
would have left the feature out; the commit that adds the guide has one.

**Not tried:** macOS and Linux by hand, and anything with a real Cloud Spanner. The two licence questions of
[ADR 0065](../../adr/0065-oide-sets-up-and-runs-spannercg.md), section 2, are still open; the guide tells people to check for use at work.

No new telemetry: `builtin_extension_toggled`, `builtin_extension_status` and `extension_project_command_run` cover the path.

Pages: [extensions](../pages/extensions.md).
