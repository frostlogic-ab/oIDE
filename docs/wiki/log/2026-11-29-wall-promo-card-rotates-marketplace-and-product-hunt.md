## [2026-11-29] build | Wall promo card rotates Marketplace and Product Hunt

The Marketplace teaser at the bottom of the Wall's Artifacts aside is now a promo card for oIDE's
own things (not ads), `screens/Wall/components/PromoCard.tsx`. It rotates through a queue every 30
minutes on wall-clock slots, so every window and every restart show the same promo; dots switch by
hand until the next slot. Queue: Marketplace, then "Find us on Product Hunt".

The Product Hunt promo reuses the website's embed ([docs-site](../pages/docs-site.md)): the same
`producthunt.com/products/oide` link and Product Hunt's dark "Find us on" badge, drawn inline in
the card rather than loaded from `api.producthunt.com` (the CSP allows no remote images and it would
leak the user's IP). The link opens in the system browser; only that exact page (not the
whole host, which serves redirect links) joined the external allow-list ([security](../pages/security.md)). New renderer event `wall_promo_clicked` (`promo`
only) in [telemetry](../pages/telemetry.md). Updated [screen-wall](../pages/screen-wall.md).
