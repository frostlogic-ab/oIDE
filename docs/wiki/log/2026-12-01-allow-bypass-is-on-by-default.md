## [2026-12-01] decision | Allow Bypass is on by default

Settings › Claude Code › Allow Bypass permissions (`claude.allowBypass`) now defaults to on
([ADR 0030](../../adr/0030-allow-bypass-on-by-default.md)). The default mode stays Auto, and Bypass is
still refused for agents in the project folder. Existing profiles keep their stored value. Updated
[security](../pages/security.md), [screen-settings](../pages/screen-settings.md),
[screen-spawn](../pages/screen-spawn.md) and [storage](../pages/storage.md).
