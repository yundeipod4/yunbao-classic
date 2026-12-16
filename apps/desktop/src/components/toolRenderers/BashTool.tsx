import { useEffect, useState } from 'react';
import type { ParsedToolDetail } from '../../services/agentActivitySteps';
import { parseToolResultForStep } from '../../services/toolSemantics';
import type { ToolStep } from '../../types';
import { ChatCodeBlock } from '../chatContentRender';
import { useChatReadingState } from '../chat/chatReadingState';
import { IconButton } from '../ui/IconButton';
import { G2IconGlyph } from '../ui/G2IconGlyph';
import { ToolOutput, ToolPanel, type Translate } from './ToolRendererPrimitives';
import type { ToolStepMetadata } from './toolRegistry';

export function BashTool({ step, parsed, metadata, t, onOpenOutput, open }: {
  step: ToolStep;
  parsed: ParsedToolDetail;
  metadata: ToolStepMetadata;
  t: Translate;
  onOpenOutput?: (step: ToolStep) => void;
  open: boolean;
}) {
  const command = metadata.bash?.command ?? '';
  const output = parseToolResultForStep(step, Infinity).body ?? '';
  const copyIsPreview = Boolean(step.result && (step.result.status !== 'complete' || step.result.characters > output.length));
  const [commandWrap, setCommandWrap] = useChatReadingState('command-wrap', false, command);
  const [outputWrap, setOutputWrap] = useChatReadingState('output-wrap', false, output);
  const [hasOpened, setHasOpened] = useState(open);
  useEffect(() => { if (open) setHasOpened(true); }, [open]);
  const wrapAction = (wrap: boolean, toggle: () => void) => <IconButton size="sm" label={t(wrap ? 'Disable word wrap' : 'Enable word wrap')} aria-pressed={wrap} onClick={toggle}>
    <G2IconGlyph name={wrap ? 'text-wrap-disabled' : 'text-wrap'} size={14} aria-hidden />
  </IconButton>;
  return (
    <div className={`g2-bash-boxes${outputWrap ? '' : ' is-output-nowrap'}`} data-testid="bash-tool-body">
      {command ? (
        <ToolPanel testId="bash-command-panel" title={step.tool || 'Bash'} meta={metadata.bash?.cwd ?? undefined} compact copyText={command} t={t} actions={wrapAction(commandWrap, () => setCommandWrap(value => !value))}>
          <div className="g2-bash-command" data-testid="tool-command-echo">{open || hasOpened ? <ChatCodeBlock lang="bash" code={command} framed={false} wrap={commandWrap} /> : null}</div>
        </ToolPanel>
      ) : null}
      <ToolPanel testId="bash-output-panel" title={t('Output')} compact copyText={output} t={t} copyLabel={t(copyIsPreview ? 'Copy output preview' : 'Copy output')} actions={output ? wrapAction(outputWrap, () => setOutputWrap(value => !value)) : undefined}>
      <ToolOutput
        parsed={parsed}
        step={step}
        metadata={metadata}
        t={t}
        showEmptyState
        onOpenOutput={onOpenOutput}
      />
      </ToolPanel>
    </div>
  );
}
