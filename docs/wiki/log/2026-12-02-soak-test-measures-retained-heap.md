## [2026-12-02] build | Soak test measures retained heap

The M2 soak test (`test/gates/m2-soak.test.ts`) failed its heap check on macOS CI twice today (once on
main, once on the budget-per-card PR): peak minus warm `heapUsed` was 176 MB against a 160 MiB bound. It
sampled `heapUsed` once a second with no GC, so the number measured when V8 had last collected, not what
stayed alive. Each sample now follows a full GC (`--expose-gc` set at run time through `node:v8`, `gc`
read from a new `node:vm` context; without it the sample stays raw). Locally the same run went from
63 → 118 MB raw to 58 → 60 MB retained, with the same number of cycles (974 vs 970). The bound is
unchanged, so a real leak now fails it sooner. Page: [testing](../pages/testing.md).
