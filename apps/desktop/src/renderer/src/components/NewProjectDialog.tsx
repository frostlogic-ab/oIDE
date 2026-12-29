import { useState } from 'react';
import { Dialog } from '@oide/ui';
import { useNewProject } from '../stores/newProject';
import { NewProjectWays } from './NewProjectWays';

/** New project: the ways a project starts (`NewProjectWays`), as a dialog from anywhere in the app. */
export function NewProjectDialog() {
  const open = useNewProject((s) => s.open);
  const tab = useNewProject((s) => s.tab);
  const [busy, setBusy] = useState(false);
  const hide = () => {
    if (!busy) useNewProject.getState().hide();
  };
  return (
    <Dialog
      open={open}
      onClose={hide}
      title="New project"
      position="top"
      width={620}
      dismissOnScrim={!busy}
      description="A project is a git repository. Every agent you spawn in it gets its own worktree and branch."
    >
      <NewProjectWays
        tab={tab}
        onTab={(t) => useNewProject.getState().setTab(t)}
        busy={busy}
        setBusy={setBusy}
        onCancel={hide}
        onDone={() => useNewProject.getState().hide()}
        tabsClassName="mt-2 px-5 gap-5 phone:px-3 phone:gap-0 phone:justify-between"
        panelClassName="px-5 pt-5 pb-5 phone:pt-4 phone:pb-0 phone:[&_input]:scroll-mb-28"
      />
    </Dialog>
  );
}
