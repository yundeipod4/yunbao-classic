import { useLanguage } from './LanguageContext';
import { G2IconGlyph } from './ui/G2IconGlyph';
import { G2MenuItem, G2MenuSeparator } from './ui/G2Menu';
import { workspaceTools } from './workspaceDetail';

type WorkspacePanelLauncherProps = {
  onOpenDiff?: () => void;
  onOpenSideChat?: () => void;
  onOpenAnnotations?: () => void;
  onOpenTaskNotes?: () => void;
  onOpenHandoff?: () => void;
};

type AdditionalTools = {
  launch: (action?: () => void) => void;
  onOpenOverview?: () => void;
  onOpenFiles?: () => void;
  onOpenOutput?: () => void;
};

export function WorkspacePanelToolItems({
  onOpenDiff,
  onOpenSideChat,
  onOpenAnnotations,
  onOpenTaskNotes,
  onOpenHandoff,
  menu,
}: WorkspacePanelLauncherProps & { menu?: AdditionalTools }) {
  const { t } = useLanguage();
  const items = [
    { id: 'changes', tool: workspaceTools.diff, action: onOpenDiff },
    { id: 'side-chat', tool: workspaceTools.sideChat, action: onOpenSideChat },
    { id: 'comments', tool: workspaceTools.annotations, action: onOpenAnnotations },
    { id: 'task-notes', tool: workspaceTools.taskNotes, action: onOpenTaskNotes },
    { id: 'handoff', tool: workspaceTools.handoff, action: onOpenHandoff },
  ];
  const renderTool = ({ id, tool, action }: { id: string; tool: (typeof workspaceTools)[keyof typeof workspaceTools]; action?: () => void }) => (
    <G2MenuItem
      key={id}
      disabled={!action}
      data-panel-launcher-item={menu ? undefined : id}
      onClick={() => menu ? menu.launch(action) : action?.()}
    >
      <G2IconGlyph name={tool.icon} size={16} aria-hidden />
      <span>{t(tool.title)}</span>
    </G2MenuItem>
  );
  return <>
    {items.map(renderTool)}
    {menu && <>
      <G2MenuSeparator />
      {renderTool({ id: 'overview', tool: workspaceTools.overview, action: menu.onOpenOverview })}
      {renderTool({ id: 'files', tool: workspaceTools.files, action: menu.onOpenFiles })}
      {renderTool({ id: 'output', tool: workspaceTools.output, action: menu.onOpenOutput })}
    </>}
  </>;
}

export function WorkspacePanelLauncher(props: WorkspacePanelLauncherProps) {
  const { t } = useLanguage();
  return (
    <div
      className="g2-workspace-panel-launcher"
      data-surface-owner="g2-panel-launcher"
      aria-label={t('Panel tools')}
    >
      <WorkspacePanelToolItems {...props} />
    </div>
  );
}
