import { z } from 'zod';
import { SetupStep } from '../../setup.js';
import { def } from '../define.js';

/** First-run setup and each project's setup list (ADR 0070). Never an answer, a path, or a project's name. */
export const SETUP_EVENTS = {
  setup_opened: def({
    from: 'renderer',
    question: 'Do people come back to setup after the first start, and from where? One each time a person opens setup; the one time it opens by itself comes before the privacy question, so only its bare screen view is sent. `status_bar` the tab of unfinished setup (a chip on a phone), `command_bar` the command Set up oIDE, `project` is Go on with setup in the settings of a project just added, `orchestrator` is the orchestrator showing it.',
    props: z.object({ from: z.enum(['status_bar', 'command_bar', 'settings', 'project', 'orchestrator']) }),
  }),
  setup_left: def({
    from: 'renderer',
    question: 'At which step do people leave setup, and how many of the six steps are done by then? One each time setup closes; `finish` is the last screen.',
    props: z.object({ step: z.enum([...SetupStep.options, 'finish']), done: z.number().int().min(0).max(SetupStep.options.length) }),
  }),
  setup_step_done: def({
    from: 'renderer',
    question: 'Which steps of setup do people finish and which do they skip? One per step that becomes done while setup is open.',
    props: z.object({ step: SetupStep }),
  }),
  setup_suggestion_used: def({
    from: 'renderer',
    question: 'Which suggested settings do people take, one at a time or all with one button? One per setting; `all` is true for the button.',
    props: z.object({
      setting: z.enum(['provider', 'reviewer', 'max_running', 'autopilot_pick', 'keep_current', 'focus', 'bypass']),
      all: z.boolean(),
    }),
  }),
  project_setup_part: def({
    from: 'renderer',
    question: "Which parts of a project's setup list do people finish, so where do projects stay short of what Autopilot needs? One per part that becomes done.",
    props: z.object({ part: z.enum(['trust', 'dependencies', 'checks', 'landing', 'board']) }),
  }),
} as const;
