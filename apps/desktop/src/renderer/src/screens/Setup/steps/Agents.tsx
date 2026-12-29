import { StepIntro } from '../StepIntro';

/** Step 2 of setup: the agent CLIs on this computer and their sign-ins. */
export default function Agents() {
  return <StepIntro title="Add your agents">oIDE runs the agent CLIs on this computer, on your own sign-in and plan. You sign in inside the CLI itself; oIDE never sees your credentials.</StepIntro>;
}
