## [2026-11-29] build | Wall promo card adds the Discord community invite

The Wall's promo card (`screens/Wall/components/PromoCard.tsx`) gets a third promo after
Marketplace and Product Hunt: "Join our Discord", with Discord's logo drawn inline (no request to
Discord) and a Discord-blurple button that opens oIDE's invite `discord.gg/CNJC7vt9K5` in the
system browser. Only that exact invite joined the external allow-list, not `discord.gg` as a whole
(it serves every server's invites) ([security](../pages/security.md)). `wall_promo_clicked` gains
the `discord` value ([telemetry](../pages/telemetry.md)). Updated [screen-wall](../pages/screen-wall.md).
