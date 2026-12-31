## [2026-12-31] build | Research agents open web pages in web mode

A research on a web server could not open a page drawn by script. Now `web_capture` runs there too, in the server's headless Chromium
(`server/web-capture.ts`), with the desktop's rules, limits and result: a new browser and profile per capture, every connection through the research
proxy, every request checked. **Only with Chromium's own sandbox on**, so not in the Docker image as it comes; the guide says how to turn it on.

- **Offered or not** is its own flag now (`webCapture` in `args.ts`, `agents.webCapture`), apart from `capturePages`. Where the tool is not offered,
  nothing in a launch names it. `CaptureBackend.capture` is optional, since a web server has `web_capture` without `capture_page`.
- **Found on the way:** Chrome 159 ignores `--force-webrtc-ip-handling-policy`. A page's WebRTC sent UDP to loopback past the proxy, in a
  design's Export too. `--webrtc-ip-handling-policy` works; both are passed.
- **Checked by hand** on Ubuntu with Chrome 159, sandbox on: the five pages of [research](../pages/research.md#checking-a-real-capture) as expected.
- ADR 0062 and ADR 0025 have amendments. Pages: [research](../pages/research.md), [security](../pages/security.md#on-a-web-server),
  [web-mode](../pages/web-mode.md#web-pages-for-a-research), [mcp-server](../pages/mcp-server.md), [testing](../pages/testing.md).
