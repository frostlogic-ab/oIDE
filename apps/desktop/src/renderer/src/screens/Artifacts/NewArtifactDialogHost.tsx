import { useProjects } from '../../stores/projects';
import { navigate, useRouter } from '../../stores/router';
import { NewArtifactDialog } from './Dialogs';
import { useNewArtifact } from './newArtifactStore';
import { openArtifactAgent } from './openArtifactAgent';

/**
 * New artifact as the Command bar and the Autopilot screen open it (newArtifactStore.ts), on every screen but
 * Artifacts, which hosts it itself. What it makes opens in Artifacts. Mounted once in App.tsx.
 */
export function NewArtifactDialogHost() {
  const request = useNewArtifact((s) => s.request);
  const projects = useProjects((s) => s.list);
  const onArtifacts = useRouter((s) => s.route.screen === 'artifacts');
  if (!request || onArtifacts) return null;
  const close = () => useNewArtifact.getState().close();
  return (
    <NewArtifactDialog
      open
      onClose={close}
      projects={projects}
      defaultProjectId={request.projectId}
      defaultKind={request.kind}
      defaultTitle={request.title}
      onCreated={(meta, agent) => {
        close();
        if (agent !== undefined) openArtifactAgent(meta.id, agent?.id);
        else navigate('artifacts', { artifactId: meta.id, open: true });
      }}
    />
  );
}
