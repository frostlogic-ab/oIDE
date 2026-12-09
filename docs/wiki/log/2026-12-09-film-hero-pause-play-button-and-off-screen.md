## [2026-12-09] build | Film hero: Pause/Play button and off-screen pause

The home page's hero film could only be paused by hovering the stage, which keyboard and touch
visitors cannot do (WCAG 2.2.2). `Landing.vue` now has a Pause/Play `<button>` with `aria-pressed`
under the clock's caption (now "10-second tour"), and pauses the film while an `IntersectionObserver`
sees the stage off-screen or the tab is hidden. `hero.css` holds every animation with
`.hx-stage.is-paused`; the hover rule became `!important` too (the keyframe shorthands had been
resetting the play state, so hover only paused the clock) and applies only on `(hover: hover)`
devices. Reduced motion hides the button. New site click event `hero-film` (`action`: pause, play).
See [docs site](../pages/docs-site.md).
