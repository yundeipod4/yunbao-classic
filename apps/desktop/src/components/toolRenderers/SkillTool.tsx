import type { ParsedToolDetail } from '../../services/agentActivitySteps';
import type { ToolStep } from '../../types';
import { ToolOutput, ToolPanel, type Translate } from './ToolRendererPrimitives';
import type { ToolStepMetadata } from './toolRegistry';
import { AnnotationCopy } from '../ComposerAnnotationsPopover';

/** Clutch's read_skill/load_skill event, presented as a G2 activity row. */
export function SkillTool({ step, parsed, metadata, t, retainedResultAvailable, workspaceRunId }: {
  step: ToolStep;
  parsed: ParsedToolDetail;
  metadata: ToolStepMetadata;
  t: Translate;
  retainedResultAvailable: boolean;
  workspaceRunId?: string;
}) {
  const skill = metadata.skill!;
  const withheld = step.result?.status === 'withheld';
  const failed = step.status === 'failed' || parsed.isError;
  // Native/member and legacy calls may have no retained-result endpoint.
  // Keep their sole evidence available without making it the invocation body.
  const inlineResult = !withheld && !failed && !retainedResultAvailable && Boolean(parsed.body);
  return (
    <ToolPanel testId="skill-tool-body" title={skill.name || t('Skill')} copyText={skill.args || skill.readerArgs}
      copyLabel={t('Copy arguments')} readingSource={skill.args + skill.readerArgs} t={t}
      actions={skill.args && skill.readerArgs ? <AnnotationCopy text={skill.readerArgs} label={t('Copy reader arguments')} /> : undefined}>
      {skill.args ? <div className="g2-skill-args" data-testid="skill-tool-arguments">{skill.args}</div> : null}
      {skill.readerArgs ? <div className="g2-skill-args" data-testid="skill-reader-arguments">{skill.readerArgs}</div> : null}
      {failed && !withheld ? <ToolOutput parsed={parsed} step={step} metadata={metadata} t={t} /> : null}
      {withheld && !workspaceRunId ? <p className="g2-tool-result-note">含敏感标记，未保留返回正文</p> : null}
      {inlineResult ? <details data-testid="skill-inline-result">
        <summary>{t('View output')}</summary>
        <ToolPanel testId="skill-inline-result-body" title={t('Result')} copyText={parsed.body} copyLabel={t('Copy output')} t={t}>
          <ToolOutput parsed={parsed} step={step} metadata={metadata} t={t} />
        </ToolPanel>
      </details> : null}
    </ToolPanel>
  );
}
