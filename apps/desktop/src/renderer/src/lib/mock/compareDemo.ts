import type { AgentSummary, CommandInput, CommandName, CommandOutput, OideBridge } from '@oide/protocol';

/**
 * Dev screenshots only (`?review=<agentId>&compare=1` in a plain browser): the mock bridge gives that
 * agent's review two evidence screenshots and a design linked on its card, so Review › Compare with
 * design can be seen without Electron, and a gate reviewer verdict whose design check found the Save button
 * green in the build and accent blue in the design (the design verdict under the reviewer verdict). The
 * images are drawn on a canvas here; nothing is fetched.
 */

const SHOTS = [
  { id: 'ev-00000000000000000000d001', caption: 'Webhook settings: matches index.html', width: 1280, height: 800 },
  { id: 'ev-00000000000000000000d002', caption: 'Webhook settings on a phone: matches index.html', width: 390, height: 844 },
];

/** A settings page, drawn as the built app (`built`) or as the design, which differs a little. */
function page(width: number, height: number, built: boolean): string {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const g = c.getContext('2d');
  if (!g) return '';
  const narrow = width < 600;
  g.fillStyle = '#0E1013';
  g.fillRect(0, 0, width, height);
  g.fillStyle = '#0B0D10';
  g.fillRect(0, 0, width, 56);
  g.fillStyle = '#E6E8EB';
  g.font = '600 18px Inter, sans-serif';
  g.fillText('Webhooks', 24, 35);
  const pad = narrow ? 16 : 48;
  const cardW = width - pad * 2;
  g.fillStyle = '#15181D';
  g.strokeStyle = '#262B33';
  g.beginPath();
  g.roundRect(pad, 88, cardW, narrow ? 520 : 420, 12);
  g.fill();
  g.stroke();
  g.fillStyle = '#E6E8EB';
  g.font = '600 16px Inter, sans-serif';
  g.fillText('Retry policy', pad + 24, 124);
  g.fillStyle = '#9AA3AE';
  g.font = '13px Inter, sans-serif';
  g.fillText('How often a failed delivery is sent again.', pad + 24, 150);
  const rows = ['Attempts', 'Backoff', 'Give up after'];
  rows.forEach((r, i) => {
    const y = 190 + i * (narrow ? 110 : 80);
    g.fillStyle = '#C9CED6';
    g.font = '13px Inter, sans-serif';
    g.fillText(r, pad + 24, y);
    g.fillStyle = '#111418';
    g.strokeStyle = '#343A44';
    g.beginPath();
    // The built field sits a little lower and narrower than the design's: what Overlay shows.
    const fx = narrow ? pad + 24 : pad + 220;
    const fy = narrow ? y + 14 : y - 22;
    g.roundRect(fx, fy + (built ? 6 : 0), (narrow ? cardW - 48 : 320) - (built ? 40 : 0), 36, 8);
    g.fill();
    g.stroke();
  });
  g.fillStyle = built ? '#7FC8A9' : '#7AA2F7';
  g.beginPath();
  g.roundRect(pad + 24, narrow ? 540 : 440, 140, 36, 8);
  g.fill();
  g.fillStyle = '#0E1013';
  g.font = '600 13px Inter, sans-serif';
  g.fillText('Save changes', pad + 44, narrow ? 563 : 463);
  return c.toDataURL('image/png').split(',')[1] ?? '';
}

export function withCompareDemo(bridge: OideBridge, agentId: string): OideBridge {
  const images = new Map<string, string>();
  const draw = (key: string, w: number, h: number, built: boolean) => {
    let v = images.get(key);
    if (!v) {
      v = page(w, h, built);
      images.set(key, v);
    }
    return v;
  };
  const withEvidence = (a: AgentSummary): AgentSummary =>
    a.id === agentId && a.review
      ? {
          ...a,
          review: { ...a.review, evidence: SHOTS.map(({ id, caption }) => ({ id, caption })) },
          reviewVerdict: {
            result: 'fail',
            summary: 'The retry policy works and is tested. The page does not follow the linked design.',
            findings: 0,
            severities: { blocker: 0, major: 0, minor: 0 },
            reviewerId: 'agt-demo-reviewer',
            provider: 'antigravity',
            builderProvider: 'claude',
            fingerprint: 'demo',
            trigger: 'gate',
            at: Date.now() - 60_000,
            design: {
              result: 'mismatch',
              findings: ['The Save changes button is accent blue in the design, green in the build.', 'The fields are narrower than in the design and sit a little lower in each row.'],
              designs: 2,
            },
          },
        }
      : a;
  const invoke = async <K extends CommandName>(command: K, input: CommandInput<K>): Promise<CommandOutput<K>> => {
    const i = input as Record<string, unknown> | undefined;
    if (command === 'agents.list') return ((await bridge.invoke('agents.list', undefined)) as AgentSummary[]).map(withEvidence) as CommandOutput<K>;
    if (command === 'review.evidence' && i?.agentId === agentId) {
      const s = SHOTS.find((x) => x.id === i.id);
      if (s) return { mediaType: 'image/png', dataBase64: draw(s.id, s.width, s.height, true), width: s.width, height: s.height } as CommandOutput<K>;
    }
    if (command === 'review.designs' && i?.agentId === agentId) return [{ status: 'available', id: 'art-webhook-design', title: 'Webhook settings', version: 7, pages: ['index.html'] }] as CommandOutput<K>;
    if (command === 'review.designShot' && i?.agentId === agentId) {
      const w = Number(i.width);
      const h = w < 600 ? 844 : 800;
      return { mediaType: 'image/png', dataBase64: draw(`design-${w}`, w, h, false), width: w, height: h, version: 7 } as CommandOutput<K>;
    }
    return bridge.invoke(command, input);
  };
  return { ...bridge, invoke: invoke as OideBridge['invoke'], on: bridge.on.bind(bridge) };
}
