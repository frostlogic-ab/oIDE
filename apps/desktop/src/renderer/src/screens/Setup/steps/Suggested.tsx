import { navigate } from '../../../stores/router';
import { useSetup } from '../../../stores/setup';
import { StepIntro } from '../StepIntro';

/** Step 4 of setup: the settings that fit the answers of How you work. */
export default function Suggested() {
  const answered = useSetup((s) => Boolean(s.state?.answers.work));
  return (
    <StepIntro title="Suggested for you">
      {answered ? (
        'Based on how you said you work.'
      ) : (
        <>
          You skipped the questions, so these suit working with Autopilot.{' '}
          <button type="button" onClick={() => navigate('setup', { step: 'how' })} className="p-0 border-0 bg-transparent text-link underline underline-offset-2 hover:text-link-hover touch:relative touch:after:absolute touch:after:-inset-3">
            Answer them
          </button>
          .
        </>
      )}{' '}
      Each switch saves at once, and all of them are in Settings.
    </StepIntro>
  );
}
