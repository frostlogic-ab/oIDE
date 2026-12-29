import { StepIntro } from '../StepIntro';

/** Step 6 of setup: open, clone or create the first project. */
export default function FirstProject() {
  return <StepIntro title="Add your first project">A project is a git repository. Every agent you spawn in it gets its own worktree and branch.</StepIntro>;
}
