import { beforeEach, describe, expect, it } from 'vitest';
import { backToBoard, openProjectSettings } from '../lib/projectSettings';
import { closeArtifactViewer, historyStepsFor, useRouter, type Route } from './router';

const wall: Route = { screen: 'wall', params: {} };
const grid = (artifactId?: string): Route => ({ screen: 'artifacts', params: artifactId ? { artifactId } : {} });
const open = (artifactId: string, cardId?: string): Route => ({ screen: 'artifacts', params: { artifactId, open: true, ...(cardId ? { cardId } : {}) } });
const r = () => useRouter.getState();

beforeEach(() => {
  useRouter.setState({ route: wall, back: [], forward: [] });
});

describe('router history', () => {
  it('navigate pushes the current route; Back and Forward walk it', () => {
    r().navigate('focus', { agentId: 'a1' });
    r().navigate('settings', {});
    expect(r().back).toEqual([wall, { screen: 'focus', params: { agentId: 'a1' } }]);
    r().goBack();
    expect(r().route).toEqual({ screen: 'focus', params: { agentId: 'a1' } });
    r().goForward();
    expect(r().route).toEqual({ screen: 'settings', params: {} });
  });

  it('replace changes the route without a step (selecting another card on the grid)', () => {
    r().navigate('artifacts', {});
    r().replace('artifacts', { artifactId: 'a' });
    r().replace('artifacts', { artifactId: 'b' });
    expect(r().back).toEqual([wall]);
  });
});

describe('an open artifact is a step after its grid (historyStepsFor)', () => {
  it('from the grid with that card selected: the grid is the step before', () => {
    expect(historyStepsFor(grid('a'), open('a'))).toEqual([grid('a')]);
  });

  it('from the grid with another card (or none) selected: the grid with this card selected', () => {
    expect(historyStepsFor(grid('b'), open('a'))).toEqual([grid('a')]);
    expect(historyStepsFor(grid(), open('a'))).toEqual([grid('a')]);
  });

  it('from another screen or another open artifact: that, then the grid', () => {
    expect(historyStepsFor(wall, open('a'))).toEqual([wall, grid('a')]);
    expect(historyStepsFor(open('d'), open('k', 'c1'))).toEqual([open('d'), grid('k')]);
  });

  it('the same artifact, open on another card: one step, no grid in between', () => {
    expect(historyStepsFor(open('k', 'c1'), open('k', 'c2'))).toEqual([open('k', 'c1')]);
  });

  it('any other route: only the current one', () => {
    expect(historyStepsFor(open('a'), wall)).toEqual([open('a')]);
    expect(historyStepsFor(wall, grid('a'))).toEqual([wall]);
  });

  it('Wall → Open artifact → Back shows the grid, a second Back the Wall; Forward the other way', () => {
    r().navigate('artifacts', { artifactId: 'a', open: true });
    r().goBack();
    expect(r().route).toEqual(grid('a'));
    r().goBack();
    expect(r().route).toEqual(wall);
    r().goForward();
    r().goForward();
    expect(r().route).toEqual(open('a'));
  });

  it('open A → Focus → Back reopens A', () => {
    useRouter.setState({ route: grid('a'), back: [], forward: [] });
    r().navigate('artifacts', { artifactId: 'a', open: true });
    r().navigate('focus', { agentId: 'ag' });
    r().goBack();
    expect(r().route).toEqual(open('a'));
    r().goBack();
    expect(r().route).toEqual(grid('a'));
  });

  it('opening the artifact that is already open adds nothing', () => {
    r().navigate('artifacts', { artifactId: 'a', open: true });
    const back = r().back;
    r().navigate('artifacts', { artifactId: 'a', open: true });
    expect(r().back).toBe(back);
  });
});

describe('closeArtifactViewer', () => {
  it('steps back to the grid when it is the step before, so Forward reopens the Viewer', () => {
    r().navigate('artifacts', { artifactId: 'a', open: true });
    closeArtifactViewer();
    expect(r().route).toEqual(grid('a'));
    expect(r().back).toEqual([wall]);
    expect(r().forward).toEqual([open('a')]);
  });

  it('replaces the route with the grid when the Viewer came with replace (a deep link)', () => {
    useRouter.setState({ route: open('a', 'c1'), back: [wall], forward: [] });
    closeArtifactViewer();
    expect(r().route).toEqual(grid('a'));
    expect(r().back).toEqual([wall]);
  });

  it('does nothing when no Viewer is open', () => {
    useRouter.setState({ route: grid('a'), back: [wall], forward: [] });
    closeArtifactViewer();
    expect(r().route).toEqual(grid('a'));
    expect(r().back).toEqual([wall]);
  });
});

describe('folders (screen-artifacts.md › Folders)', () => {
  it('each folder stepped into is a step: Back and Forward walk the folders', () => {
    r().navigate('artifacts', {});
    r().navigate('artifacts', { folderId: 'clients' });
    r().navigate('artifacts', { folderId: 'acme' });
    r().goBack();
    expect(r().route).toEqual({ screen: 'artifacts', params: { folderId: 'clients' } });
    r().goBack();
    expect(r().route).toEqual(grid());
    r().goForward();
    expect(r().route).toEqual({ screen: 'artifacts', params: { folderId: 'clients' } });
  });

  it('an artifact opened in a folder keeps it: the step before and closing are that folder', () => {
    r().navigate('artifacts', { folderId: 'acme' });
    r().replace('artifacts', { artifactId: 'a', folderId: 'acme' });
    r().navigate('artifacts', { artifactId: 'a', open: true, folderId: 'acme' });
    expect(r().back).toEqual([wall, { screen: 'artifacts', params: { artifactId: 'a', folderId: 'acme' } }]);
    closeArtifactViewer();
    expect(r().route).toEqual({ screen: 'artifacts', params: { artifactId: 'a', folderId: 'acme' } });
    expect(r().forward).toEqual([{ screen: 'artifacts', params: { artifactId: 'a', open: true, folderId: 'acme' } }]);
  });

  it('the same artifact in another folder (a search result) puts that grid in between', () => {
    expect(historyStepsFor({ screen: 'artifacts', params: { artifactId: 'a' } }, { screen: 'artifacts', params: { artifactId: 'a', open: true, folderId: 'acme' } })).toEqual([
      { screen: 'artifacts', params: { artifactId: 'a', folderId: 'acme' } },
    ]);
  });
});

describe("the way back from a project's settings (`from`)", () => {
  const settled: Route = { screen: 'settings', params: { section: 'projects', from: { boardId: 'b' } } };

  it('openProjectSettings puts it in the route only when given', () => {
    openProjectSettings('p', 'project-setup', 'setup');
    expect(r().route).toEqual({ screen: 'settings', params: { section: 'projects', anchor: 'project-setup', projectId: 'p', from: 'setup' } });
    openProjectSettings('p', 'checks');
    expect(r().route).toEqual({ screen: 'settings', params: { section: 'projects', anchor: 'checks', projectId: 'p' } });
  });

  it('Back and Forward keep it', () => {
    useRouter.setState({ route: settled, back: [], forward: [] });
    r().navigate('usage', {});
    r().goBack();
    expect(r().route).toEqual(settled);
  });

  it('backToBoard is a step Back to the board as it was left', () => {
    r().navigate('artifacts', { artifactId: 'b', open: true, cardId: 'c1' });
    openProjectSettings('p', 'project-setup', { boardId: 'b' });
    backToBoard('b');
    expect(r().route).toEqual(open('b', 'c1'));
    expect(r().forward).toHaveLength(1);
  });

  it('backToBoard opens the board when another screen came before', () => {
    useRouter.setState({ route: settled, back: [open('other')], forward: [] });
    backToBoard('b');
    expect(r().route).toEqual(open('b'));
    expect(r().back).toEqual([open('other'), settled, grid('b')]);
  });
});
