# ADR 0048: Serve past artifact versions read-only

- Status: accepted
- Date: 2026-12-08
- Departs from: the artifact preview rules of SEC-17 / SEC-32 (`resolveArtifactUrl` serves the current
  version only and never `.versions`); builds on ADR 0013 (React designs), ADR 0014 (multi-file
  artifacts and their `.versions/<n>/` snapshots), ADR 0015 and ADR 0032 (the preview CSP).

## Context
History › view of a past design version rendered only the entry's HTML through `srcdoc` with an empty
sandbox: no scripts, no relative files (CSS, images, other pages), and a React design showed a notice
instead. For multi-file and React designs, most real work, a person could not see what v3 looked like
before restoring it. A later visual compare needs the same thing. Every file of every version is
already on disk as a full snapshot in `.versions/<n>/`, which the preview protocol refuses on purpose.

## Decision
- Main serves version n's snapshot read-only at `oide-artifact://<id>/__oide/v/<n>/<path>`, inside
  oIDE's own `__oide/` namespace (exact spelling, `n` a plain positive number). The request names only
  the number; `ArtifactStore.versionSnapshot(id, n)` resolves `.versions/<n>/` (`resolveInside`, no
  links, the version must exist and be at most the current one) and the entry that version had. A
  `.versions` segment is never reachable from a request path.
- The file path passes `isSafeArtifactPath` (no `..`, backslash, NUL, reserved names at the top, `~<digit>`
  8.3 names), then `fileInsideFolder` on the snapshot's real folder: the same SEC-17 / SEC-32 checks the
  current version gets (case-folded deny list before and after resolving, real paths inside), plus
  `noLinks`: a link or junction in any component is refused, even one that stays inside.
- Same host, so the same `cspFor(id)` (ADR 0032), the same network reporter and picker scripts, and a
  React version's `index.html` is the generated page of that version's own source (ADR 0013).
- `artifacts.previewUrl { id, version? }` returns the versioned URL of that version's entry;
  `invalid_input` for 0, a version past the current one, or a snapshot that is gone (boards).
- The renderer's History view loads that URL in the same `sandbox="allow-scripts"` frame; `srcdoc`
  stays only as the fallback when main serves no URL. Comment and Select stay off on past versions.

## Consequences
- Past multi-file and React versions render as they looked, from the snapshot, and nothing can write
  through this path (it only reads).
- One more read path into the artifact folder: it is narrower than the current version's (a number
  the store resolves, a safe relative path, no links at all), and the tests in
  `artifact-preview.test.ts` cover each refusal.
- Relative links resolve inside the same snapshot; a root-absolute link in an old page (`/site.css`)
  still reaches the current version's file, since nothing in the page is rewritten. Snapshots that boards prune are gone,
  so their versions answer `invalid_input`.
