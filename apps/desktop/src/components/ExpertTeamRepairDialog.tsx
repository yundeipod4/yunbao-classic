import { useState } from 'react';
import type { ExpertDefinition, ExpertTeamLibrary, SavedExpertTeam, SaveExpertTeamRequest } from '@yunbao/workstation-shared-types';
import { createTeamRepairRequest, ExpertTeamSaveError, saveExpertTeam } from '../services/expertTeamLibrary';
import { ExpertAvatar } from './ExpertAvatar';
import { Dialog } from './ui/Dialog';
import { Button } from './ui/Button';
import { Field } from './ui/Field';
import { G2Select } from './ui/G2Select';

/** Repairs exact local or external references through the same native Project save. */
export function ExpertTeamRepairDialog({ saved, agents, onClose, onSaved }: {
  saved: SavedExpertTeam; agents: ExpertDefinition[]; onClose: () => void; onSaved: (library: ExpertTeamLibrary) => void;
}) {
  const [replacements, setReplacements] = useState<Record<string, string | null>>({});
  const [request, setRequest] = useState<SaveExpertTeamRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const experts = agents.filter(agent => agent.profileKind === 'expert');
  const retainedIds = [saved.coordinatorId, ...saved.memberIds].filter(Boolean);
  let draft: SaveExpertTeamRequest | undefined;
  let issue: string | undefined;
  try { draft = createTeamRepairRequest(saved, replacements, ''); }
  catch (reason) { issue = reason instanceof Error ? reason.message : String(reason); }
  const save = async () => {
    if (busy || (!request && !draft)) return;
    const pending = request ?? { ...draft!, publication_id: crypto.randomUUID() };
    setRequest(pending); setBusy(true); setError(null);
    try {
      const library = await saveExpertTeam(pending);
      if (library.savedRef !== saved.source.ref || !library.teams.some(team => team.source.ref === saved.source.ref && !team.missingRefs.length)) {
        throw new Error('修复回执未确认原团队，请核对同一请求。');
      }
      onSaved(library); onClose();
    } catch (reason) {
      if (reason instanceof ExpertTeamSaveError && reason.status >= 400 && reason.status < 500) setRequest(null);
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setBusy(false); }
  };
  return <Dialog title="修复团队引用" description={`「${saved.name}」有 ${saved.missingRefs.length} 位专家不可用。只影响以后新接受的任务。`}
    onClose={onClose} closeDisabled={busy} closeOnEsc={!busy} closeOnOverlay={!busy} purpose="expert-team-task"
    footer={<><Button variant="ghost" disabled={busy} onClick={onClose}>取消</Button>
      <Button variant="inverted" disabled={busy || (!request && !draft)} onClick={() => { void save(); }}>
        {busy ? '正在保存…' : request ? '核对原修复请求' : '保存修复'}
      </Button></>}>
    <div className="g2-team-task-form">
      <p className="g2-expert-muted">替换专家将继承该角色原有的协作关系和资料范围；移除成员只删除其相关引用，不扩大资料范围。</p>
      {saved.missingRefs.map(ref => {
        const coordinator = saved.roleRefs.coordinator === ref;
        const label = coordinator ? '协调专家' : `成员 ${saved.roleRefs.members.indexOf(ref) + 1}`;
        const selected = replacements[ref];
        const agent = experts.find(item => item.id === selected);
        const usedElsewhere = Object.entries(replacements).filter(([source]) => source !== ref).map(([, id]) => id);
        return <section key={ref} className="g2-team-context-scope" aria-label={`修复${label}`}>
          <Field label={`${label}不可用`}><G2Select ariaLabel={`替换${label}`} placeholder="选择替换专家" disabled={busy || Boolean(request)}
            value={selected === null ? '__remove_member__' : selected ?? ''}
            options={[...experts.map(item => ({ value: item.id, label: item.name, disabled: retainedIds.includes(item.id) || usedElsewhere.includes(item.id) })),
              ...(!coordinator ? [{ value: '__remove_member__', label: '移除此成员' }] : [])]}
            onChange={value => { setReplacements(current => ({ ...current, [ref]: value === '__remove_member__' ? null : String(value) })); setError(null); }} /></Field>
          {agent ? <span className="g2-team-task-member__name"><ExpertAvatar agent={agent} size="menu" /><span>{agent.name}</span></span> : null}
          <details className="g2-team-missing-ref"><summary>原引用</summary><code>{ref}</code></details>
        </section>;
      })}
      {error ? <p className="g2-team-task-error" role="alert">{error}</p> : issue ? <p className="g2-expert-muted" role="status">{issue}</p> : null}
    </div>
  </Dialog>;
}
