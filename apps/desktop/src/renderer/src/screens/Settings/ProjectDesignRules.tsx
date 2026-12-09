import { useCallback, useEffect, useState } from 'react';
import type { CommandOutput, DesignRulesSource, Project } from '@oide/protocol';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { toast } from '../../stores/ui';
import { DesignRulesPicker } from '../Artifacts/DesignRules';
import { Row, SavedToProject, outlineBtn } from './ui';

/**
 * Settings › Projects › Design rules: the project's default style guide for its designs, a doc artifact or a
 * Markdown file of the project (`.oide/config.json` › `designRules`, trusted projects only). A design's own
 * choice in its Agent panel wins; None there turns the default off for that design. See artifacts.md › Design rules.
 */
export function ProjectDesignRules({ project }: { project: Project }) {
  const [state, setState] = useState<CommandOutput<'settings.projectDesignRules'> | null>(null);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    oide.invoke('settings.projectDesignRules', { projectId: project.id }).then(setState, () => setState(null));
  }, [project.id]);
  useEffect(load, [load]);

  const save = async (rules: DesignRulesSource | null) => {
    setBusy(true);
    try {
      await oide.invoke('settings.saveProjectDesignRules', { projectId: project.id, rules });
      load();
    } finally {
      setBusy(false);
    }
  };

  const rules = state?.rules;
  const desc = rules
    ? state?.problem
      ? `Can't read ${state.label ?? 'it'}: ${state.problem}`
      : `Designs follow ${rules.source === 'project_file' ? rules.path : `the doc "${state?.label ?? ''}"`} unless they pick their own.`
    : 'No default: designs follow only the rules picked in their Agent panel.';
  return (
    <Row
      title="Design rules"
      desc={
        <>
          {desc}
          <SavedToProject file="config.json" className="mt-0.5" />
        </>
      }
      info="The style guide every design of this project follows: its agent reads it before its first change and follows it (colours, type, spacing, components), and flags a request that goes against it. A design can pick its own rules, or None, in its Agent panel. Saved in .oide/config.json, so the team shares it."
    >
      {({ descId }) => (
        <div className="flex items-center gap-2">
          <button type="button" className={outlineBtn} aria-label={rules ? "Change the project's default design rules" : 'Choose default design rules for the project'} aria-describedby={descId} disabled={busy || !state} onClick={() => setPicking(true)}>
            {rules ? 'Change…' : 'Choose…'}
          </button>
          {rules && (
            <button
              type="button"
              className={outlineBtn}
              aria-label="Clear the project's default design rules"
              disabled={busy}
              onClick={() => void save(null).catch((err: unknown) => toast(ipcErrorMessage(err), 'error'))}
            >
              Clear
            </button>
          )}
          <DesignRulesPicker
            open={picking}
            onClose={() => setPicking(false)}
            title={`Design rules for ${project.name}`}
            description="Every design of this project follows them unless it picks its own."
            projectId={project.id}
            repoDocsOnly
            current={rules}
            noneChosen={!rules}
            noneLabel="No default"
            onPick={async (r) => {
              await save(r && r.source !== 'none' ? r : null);
              setPicking(false);
            }}
            onNone={async () => {
              await save(null);
              setPicking(false);
            }}
            onWritten={() => {
              load();
              setPicking(false);
            }}
          />
        </div>
      )}
    </Row>
  );
}
