## [2027-01-02] build | A test holds a design's Export to its dead proxy for WebRTC

[ADR 0025](../../adr/0025-web-mode.md) says a design's Export may use WebRTC only through the dead proxy, but the tests
probed only HTTP. `design-render.test.ts` now exports, in a real Chromium, a design that opens an `RTCPeerConnection`
with a STUN server on a local UDP port: the script runs to its end and the port gets nothing.

- **Checked against the bug**: with `--webrtc-ip-handling-policy` taken out of `chromiumArgs`, Google Chrome
  159.0.8154.112 sent 5 UDP packets to the port and the test failed.
- Export itself did not change. See [artifacts](../pages/artifacts.md#export).
