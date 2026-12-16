import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { WorkmethodBundleImport, WorkmethodBundleResult, WorkmethodBundleReview, WorkmethodEnvironment, WorkmethodRequirement } from '@yunbao/workstation-shared-types';
import { BundleImportError, bundleBindingOptions, bundleRequirementName, bundleResource, bundleResourceLabel, importWorkmethodBundle, readWorkmethodFile, reviewWorkmethodBundle } from '../services/expertBundles';
import { Dialog } from './ui/Dialog';
import { Button } from './ui/Button';
import { Field } from './ui/Field';
import { G2Select } from './ui/G2Select';
import { Banner } from './ui/Banner';
import './experts.css';

const steps = ['检查工作包', '处理冲突', '本机环境', '确认导入'];
const thinkingLabel = (level: string) => ({ low: '低', medium: '中', high: '高', xhigh: '超高', max: '最大', minimal: '最少', none: '不思考' } as Record<string, string>)[level] ?? level;

/** App keeps this component mounted: hiding does not discard an unknown publication.
 * Pragma's phased import is adapted to the existing Dialog and native API, not
 * its separate installer database. Reference: PragmaBundleDialog, 5232703. */
export function WorkmethodImportDialog({ open, onClose, onReferencePackage, onImported, onPrepare }: {
  open: boolean; onClose: () => void; onReferencePackage: () => void; onImported: () => void;
  onPrepare: (ref: string, revision: number) => Promise<void>;
}) {
  const [file, setFile] = useState<{ name: string; content: string } | null>(null);
  const [review, setReview] = useState<WorkmethodBundleReview | null>(null);
  const [step, setStep] = useState(0);
  const [conflicts, setConflicts] = useState<Record<string, WorkmethodBundleImport['conflicts'][number]['action']>>({});
  const [environment, setEnvironment] = useState<Record<string, WorkmethodEnvironment>>({});
  const [request, setRequest] = useState<WorkmethodBundleImport | null>(null);
  const [result, setResult] = useState<WorkmethodBundleResult | null>(null);
  const [busy, setBusy] = useState<'read' | 'import' | 'prepare' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reading = useRef<AbortController | null>(null);
  const writing = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const locked = Boolean(request) || busy !== null;
  useEffect(() => {
    if (!open) { reading.current?.abort(); setBusy(current => current === 'read' ? null : current); }
    return () => reading.current?.abort();
  }, [open]);
  const reset = () => {
    setFile(null); setReview(null); setRequest(null); setResult(null); setStep(0);
    setConflicts({}); setEnvironment({}); setError(null);
  };
  const inspect = async (selected?: File) => {
    if (locked || (!selected && !file)) return;
    reading.current?.abort();
    const controller = new AbortController(); reading.current = controller;
    setBusy('read'); setError(null); setReview(null); setStep(0);
    setConflicts({}); setEnvironment({});
    try {
      const next = selected ? { name: selected.name, content: await readWorkmethodFile(selected) } : file!;
      if (controller.signal.aborted) return;
      setFile(next);
      const value = await reviewWorkmethodBundle(next.content, controller.signal);
      if (!controller.signal.aborted) setReview(value);
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
    } finally { if (!controller.signal.aborted) setBusy(null); }
  };
  const submit = async () => {
    if (busy || writing.current || !review || !file) return;
    writing.current = true;
    const pending = request ?? { content_base64: file.content, base_revision: review.baseRevision, publication_id: crypto.randomUUID(),
      conflicts: review.conflicts.map(item => ({ resourceRef: item.ref, action: conflicts[item.ref], localRefs: [...new Set(item.matches.map(match => match.localRef))] })),
      environment: Object.values(environment) };
    setRequest(pending); setBusy('import'); setError(null);
    try {
      const accepted = await importWorkmethodBundle(pending);
      setResult(accepted); setRequest(null); onImported();
    } catch (reason) {
      // 4xx on the initial request is a known rejection, not an installation
      // rollback. After an unknown response retain the original request even
      // on a later rejection; never authorize a second publication by guessing.
      if (!request && reason instanceof BundleImportError && reason.status >= 400 && reason.status < 500) {
        setRequest(null); setReview(null); setStep(0);
      }
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { writing.current = false; setBusy(null); }
  };
  const prepare = async (ref: string) => {
    if (!result || busy) return;
    setBusy('prepare'); setError(null);
    try { await onPrepare(ref, result.snapshot.revision); onClose(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(null); }
  };
  const setBinding = (id: string, value?: WorkmethodEnvironment) => setEnvironment(current => {
    const next = { ...current }; if (value) next[id] = value; else delete next[id]; return next;
  });
  const chooseConflict = (ref: string, action: WorkmethodBundleImport['conflicts'][number]['action']) => {
    setConflicts(current => ({ ...current, [ref]: action }));
    if (action === 'keep_local') setEnvironment(current => Object.fromEntries(Object.entries(current).filter(([id]) =>
      id !== ref && review?.manifest.requirements.find(item => item.id === id)?.ownerRef !== ref)));
  };
  const requiredUnbound = review ? review.manifest.requirements.filter(item => item.required && conflicts[item.ownerRef] !== 'keep_local' && !environment[item.id]).length
    + review.unboundExperts.filter(ref => conflicts[ref] !== 'keep_local' && !environment[ref]).length : 0;
  const blockedExtension = review?.manifest.extensions.some(item => item.required);
  const unresolvedConflicts = review?.conflicts.some(item => !conflicts[item.ref]);
  if (!open) return null;
  return <Dialog title="导入专家与工作方式" purpose="workmethod-import" size="lg" onClose={onClose}
    closeDisabled={busy === 'import' || busy === 'prepare'} closeOnEsc={busy !== 'import' && busy !== 'prepare'} closeOnOverlay={busy !== 'import' && busy !== 'prepare'}
    footer={<>
      <Button variant="ghost" disabled={busy === 'import' || busy === 'prepare'} onClick={onClose}>{result ? '完成' : '暂时关闭'}</Button>
      {result ? <Button variant="secondary" disabled={Boolean(busy)} onClick={reset}>导入另一个包</Button> : request ?
        <Button variant="inverted" disabled={Boolean(busy)} onClick={() => { void submit(); }}>{busy ? '正在核对…' : '核对原导入请求'}</Button> : <>
          {step > 0 ? <Button variant="secondary" disabled={locked} onClick={() => setStep(current => current === 2 && !review?.conflicts.length ? 0 : current - 1)}>上一步</Button> : null}
          <Button variant="inverted" disabled={locked || !review || blockedExtension || (step === 1 && unresolvedConflicts)} onClick={() => {
            if (step === 3) void submit(); else setStep(current => current === 0 && !review?.conflicts.length ? 2 : current + 1);
          }}>{busy === 'read' ? '正在检查…' : step === 3 ? '确认导入' : '下一步'}</Button>
        </>}
    </>}>
    <div className="g2-workmethod-import">
      {!result ? <ol className="g2-workmethod-import__steps" aria-label="导入步骤">{steps.map((label, index) =>
        <li key={label} aria-current={step === index ? 'step' : undefined}>{index + 1} · {label}</li>)}</ol> : null}
      {error ? <Banner variant="danger">{error}</Banner> : null}
      {request && !busy ? <Banner>导入结果尚未确认。请核对原请求，不会重复安装或另建一份导入。关闭后可从“导入”返回；退出 App 不保留本次待核对内容。</Banner> : null}
      {result ? <>
        <header><h3>工作方式已保存</h3><p className="g2-expert-muted">尚未召唤或发送。准备任务后，再核对本次目标、资料和权限。</p></header>
        {result.unresolvedRequirements.length || result.unboundExperts.length ? <Banner>仍有 {result.unresolvedRequirements.length + result.unboundExperts.length} 项环境未配置。保存定义不代表可以执行。</Banner> : null}
        <div className="g2-workmethod-import__resources">{result.roots.map(ref => {
          const resource = bundleResource(result.snapshot, ref);
          return <section key={ref} className="g2-workmethod-import__resource"><div><strong>{resource?.metadata.name ?? ref}</strong><span className="g2-expert-muted">{resource ? bundleResourceLabel(resource.kind) : '原资源'}</span></div>
            {/^(expert|team|flow):/.test(ref) ? <Button size="sm" variant="secondary" disabled={Boolean(busy)} onClick={() => { void prepare(ref); }}>准备任务</Button> : null}</section>;
        })}</div>
        <details><summary>导入结果与待配置项</summary><p className="g2-expert-muted">修订 {result.snapshot.revision} · 已有任务不改写</p>
          {result.unresolvedRequirements.map(item => <p key={item.id}>{item.name} · 未绑定</p>)}
          {result.unboundExperts.map(ref => <p key={ref}>{bundleResource(result.snapshot, ref)?.metadata.name ?? ref} · 未配置模型</p>)}
        </details>
      </> : step === 0 ? <>
        <header><h3>带入一套可复用的工作方式</h3><p className="g2-expert-muted">工作包可包含专家、专家团、流程与方法。先检查内容，再决定如何导入。</p></header>
        <input data-input-owner="workmethod-import-file-picker" ref={fileInput} type="file" accept=".pragma" aria-label="选择工作方式包" hidden onChange={event => {
          const selected = event.target.files?.[0]; event.target.value = ''; if (selected) void inspect(selected);
        }} />
        <div className="g2-workmethod-import__actions"><Button variant="secondary" disabled={locked} onClick={() => fileInput.current?.click()}>{file ? '更换工作包' : '选择 .pragma 工作包'}</Button>
          {file ? <Button variant="ghost" disabled={locked} onClick={() => { void inspect(); }}>重新检查</Button> : null}</div>
        {file ? <p className="g2-expert-muted">{file.name}</p> : null}
        {review ? <>
          <div className="g2-workmethod-import__resources">{review.manifest.roots.map(ref => {
            const resource = bundleResource(review, ref);
            return <section key={ref} className="g2-workmethod-import__resource"><div><strong>{resource?.metadata.name ?? ref}</strong>
              <span className="g2-expert-muted">{resource ? bundleResourceLabel(resource.kind) : '原资源'} · {resource?.metadata.description}</span></div></section>;
          })}</div>
          <p>{review.resources.length} 项定义 · {review.skillPayloads.length} 份包内方法 · {review.conflicts.length} 项冲突</p>
          {blockedExtension ? <Banner variant="danger">此包需要当前未支持的扩展，不能导入：{review.manifest.extensions.filter(item => item.required).map(item => item.id).join('、')}</Banner> : null}
          <details><summary>来源与随包内容</summary><p className="g2-expert-muted">包创建于 {review.manifest.createdAt}。检查不会运行脚本、启用 Hook／MCP 或启动任务。</p>
            {review.resources.map(resource => <p key={`${resource.kind}:${resource.metadata.id}`}>{resource.metadata.name} · {bundleResourceLabel(resource.kind)}</p>)}
          </details>
        </> : null}
        <div className="g2-workmethod-import__legacy"><p className="g2-expert-muted">已有 WorkBuddy 等专家参考包？</p>
          <Button variant="ghost" disabled={locked} onClick={onReferencePackage}>从参考目录／ZIP 制作专家</Button></div>
      </> : step === 1 && review ? <>
        <header><h3>核对已有定义</h3><p className="g2-expert-muted">同名不等于同一位专家。每项冲突都由你选择，不自动覆盖。</p></header>
        {review.conflicts.map(item => <section className="g2-workmethod-import__binding" key={item.ref}>
          <Field label={item.importedName}><G2Select ariaLabel={`${item.importedName}的冲突处理`} value={conflicts[item.ref] ?? ''} placeholder="选择处理方式" disabled={locked}
            options={[{ value: 'copy', label: '另存副本' }, { value: 'keep_local', label: '保留本地定义', disabled: !item.updateAllowed },
              { value: 'update', label: '更新本地定义', disabled: !item.updateAllowed || item.external }]}
            onChange={value => chooseConflict(item.ref, value as WorkmethodBundleImport['conflicts'][number]['action'])} /></Field>
          {item.matches.map(match => <p className="g2-expert-muted" key={`${match.kind}:${match.localRef}`}>{match.localName} · {match.kind === 'identity' ? '身份相同' : '名称相同'}</p>)}
          {!item.updateAllowed ? <p className="g2-expert-muted">{item.updateBlockedReason}</p> : item.external ? <p className="g2-expert-muted">既有角色仍在原编辑器修改，此处不能覆盖。</p> : null}
          <details><summary>准确引用</summary>{item.matches.map(match => <p key={`${match.kind}:${match.localRef}`}><code>{match.localRef}</code></p>)}</details>
        </section>)}
      </> : step === 2 && review ? <>
        <header><h3>接入本机能力</h3><p className="g2-expert-muted">只绑定明确选择的能力；也可以暂不配置，先保存定义。</p></header>
        {review.manifest.requirements.filter(item => conflicts[item.ownerRef] !== 'keep_local').map(item => <BundleBindingField key={item.id} review={review}
          requirement={item} value={environment[item.id]} disabled={locked} onChange={value => setBinding(item.id, value)} />)}
        {review.unboundExperts.filter(ref => conflicts[ref] !== 'keep_local').map(ref => <ModelBindingField key={ref} name={bundleResource(review, ref)?.metadata.name ?? ref}
          review={review} value={environment[ref]} disabled={locked} onChange={choice => setBinding(ref, choice ? { ...choice, kind: 'expert-runtime', expertRef: ref } : undefined)} />)}
        {!review.manifest.requirements.length && !review.unboundExperts.length ? <p className="g2-expert-muted">此包无需额外环境绑定。</p> : null}
      </> : step === 3 && review ? <>
        <header><h3>确认本次导入</h3><p className="g2-expert-muted">{file?.name} · {review.resources.length} 项定义</p></header>
        {requiredUnbound ? <Banner>有 {requiredUnbound} 项必需环境尚未配置；本次仅保存定义，使用前仍需补齐。</Banner> : null}
        <p>已选择 {Object.values(environment).filter(item => item.kind === 'skill-payload').length} 份包内方法安装。安装不代表已经读取、调用或执行脚本。</p>
        <p className="g2-expert-muted">已有会话和任务保持原配置。工作区、任务资料和文件修改权限在准备任务时核对。</p>
        <details><summary>查看本次选择</summary>
          {review.conflicts.map(item => <p key={item.ref}>{item.importedName} · {{ copy: '另存副本', update: '更新本地定义', keep_local: '保留本地定义' }[conflicts[item.ref]]}</p>)}
          {Object.entries(environment).map(([id, item]) => {
            const requirement = review.manifest.requirements.find(value => value.id === id);
            return <p key={id}>{requirement ? bundleRequirementName(review, requirement) : bundleResource(review, id)?.metadata.name} · {environmentLabel(item, review)}</p>;
          })}
        </details>
      </> : null}
    </div>
  </Dialog>;
}

function environmentLabel(value: WorkmethodEnvironment, review: WorkmethodBundleReview) {
  if (value.kind === 'runtime' || value.kind === 'expert-runtime') return `${review.environmentOptions?.models.find(item => item.key === value.key)?.name ?? value.key} · ${value.thinkingLevel === null ? '默认思考' : thinkingLabel(value.thinkingLevel)}`;
  return value.kind === 'skill' ? `本机方法 ${value.key}` : ({ 'skill-payload': '安装包内方法', tools: '云宝工具', 'task-file': '任务文件' })[value.kind];
}
type BindingProps = { review: WorkmethodBundleReview; value?: WorkmethodEnvironment; disabled: boolean; onChange: (value?: WorkmethodEnvironment) => void };
function ModelBindingField({ name, review, value, disabled, onChange, children }: Omit<BindingProps, 'onChange'> & {
  name: string; children?: ReactNode; onChange: (value?: { key: string; modelId: string; thinkingLevel: string | null }) => void;
}) {
  const selected = value?.kind === 'runtime' || value?.kind === 'expert-runtime' ? value : undefined;
  const model = review.environmentOptions?.models.find(item => item.key === selected?.key);
  return <section className="g2-workmethod-import__binding"><Field label={name} hint="模型连接不会随包导入，不读取或复制凭据。">
    <G2Select ariaLabel={`${name}的模型`} value={selected?.key ?? ''} disabled={disabled} options={[{ value: '', label: '暂不配置' },
      ...(review.environmentOptions?.models ?? []).map(item => ({ value: item.key, label: `${item.name} · ${item.providerName}` }))]}
      onChange={key => { const chosen = review.environmentOptions?.models.find(item => item.key === key);
        onChange(chosen ? { key: chosen.key, modelId: chosen.modelId, thinkingLevel: null } : undefined); }} />
  </Field>{model && selected && model.thinkingLevels.length ? <Field label="思考强度"><G2Select ariaLabel={`${name}的思考强度`} disabled={disabled}
    value={selected.thinkingLevel ?? ''} options={[{ value: '', label: '默认' }, ...model.thinkingLevels.map(level => ({ value: level, label: thinkingLabel(level) }))]}
    onChange={level => onChange({ key: selected.key, modelId: selected.modelId, thinkingLevel: level ? String(level) : null })} /></Field> : null}{children}</section>;
}
function BundleBindingField({ review, requirement, value, disabled, onChange }: BindingProps & { requirement: WorkmethodRequirement }) {
  const options = bundleBindingOptions(review, requirement);
  const name = bundleRequirementName(review, requirement);
  if (options.some(item => item.kind === 'runtime')) return <ModelBindingField name={name} review={review} value={value} disabled={disabled}
    onChange={choice => onChange(choice ? { ...choice, kind: 'runtime', requirementId: requirement.id } : undefined)}>
    <BundleBindingSource review={review} requirement={requirement} />
  </ModelBindingField>;
  return <section className="g2-workmethod-import__binding"><Field label={`${name}${requirement.required ? ' · 必需' : ' · 可选'}`}
    hint={options.length ? requirement.description : '当前宿主不能绑定此依赖；可保留定义，不表示已配置。'}>
    <G2Select ariaLabel={`${name}的本机能力`} value={value?.kind ?? ''} disabled={disabled || !options.length}
      options={[{ value: '', label: '暂不配置' }, ...options]} onChange={key => {
        const choice = options.find(item => item.value === key);
        if (!choice) onChange(undefined);
        else if (choice.kind === 'skill') onChange({ kind: 'skill', requirementId: requirement.id, key: choice.key });
        else if (choice.kind !== 'runtime') onChange({ kind: choice.kind, requirementId: requirement.id });
      }} />
  </Field><BundleBindingSource review={review} requirement={requirement} /></section>;
}
function BundleBindingSource({ review, requirement }: { review: WorkmethodBundleReview; requirement: WorkmethodRequirement }) {
  const payload = review.skillPayloads.find(item => item.requirementId === requirement.id);
  return <details><summary>{payload ? `包内方法 · ${payload.files.length} 个文件` : '来源与标识'}</summary>
    <p className="g2-expert-muted">原始名称：{bundleResource(review, requirement.ownerRef)?.metadata.name ?? requirement.name}</p>
    <p className="g2-expert-muted">来源引用：<code>{requirement.ownerRef}</code></p>
    {payload ? <><p>{payload.description}</p><p className="g2-expert-muted">仅安装所选资源，不会执行脚本。原方法的调用限制保留。</p>
      {payload.files.map(item => <p key={item.path}><code>{item.path}</code>{item.executable ? ' · 可执行文件' : ''}</p>)}
    </> : null}
  </details>;
}
