import { useEffect, useRef, useState } from 'react';
import { fetchPermissionRules, savePermissionRules, type PermissionRule } from '../services/permissionApi';
import { useLanguage } from './LanguageContext';
import { Button } from './ui/Button';
import { G2Select } from './ui/G2Select';
import { IconButton } from './ui/IconButton';
import { Input } from './ui/Input';
import { YunbaoIcon } from './ui/YunbaoIcon';

type DraftRule = PermissionRule & { id: number };

/** An editor for the existing ordered command policy, not another permission owner. */
export function PermissionRulesSettings() {
  const { t } = useLanguage();
  const [rules, setRules] = useState<DraftRule[] | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false);
  const [reload, setReload] = useState(0);
  const visit = useRef(0);
  const nextId = useRef(0);
  const withIds = (items: PermissionRule[]) => items.map(item => ({ ...item, id: nextId.current++ }));

  useEffect(() => {
    const request = ++visit.current;
    setLoading(true);
    setError('');
    void fetchPermissionRules().then(items => {
      if (request === visit.current) setRules(withIds(items));
    }).catch((err: unknown) => {
      if (request === visit.current) setError(String(err));
    }).finally(() => {
      if (request === visit.current) setLoading(false);
    });
    return () => { visit.current += 1; };
  }, [reload]);

  function edit(items: DraftRule[]) {
    setRules(items);
    setDirty(true);
    setSaved(false);
    setError('');
  }
  function move(index: number, delta: number) {
    const items = [...rules!];
    [items[index], items[index + delta]] = [items[index + delta], items[index]];
    edit(items);
  }
  async function save() {
    const request = visit.current;
    setSaving(true);
    setError('');
    try {
      const items = await savePermissionRules(rules!.map(({ pattern, action }) => ({ pattern, action })));
      if (request !== visit.current) return;
      setRules(withIds(items));
      setDirty(false);
      setSaved(true);
    } catch (err) {
      if (request === visit.current) setError(String(err));
    } finally {
      if (request === visit.current) setSaving(false);
    }
  }

  return <section className="g2-settings-section" data-testid="permission-rules-settings">
    <h3 className="g2-settings-section__title">{t('Command permission rules')}</h3>
    <p className="g2-settings-hint">{t('Rules apply to Yunbao HTTP Agent and MCP commands, not CLI policies. First matching rule wins; patterns are case-insensitive regular expressions (invalid expressions match literally). Allow never bypasses dangerous-command confirmation or read-only mode.')}</p>
    {loading ? <p className="g2-settings-hint" role="status">{t('Loading rules…')}</p> : null}
    {error ? <p className="g2-settings-hint g2-permission-rules__error" role="alert">{t('Permission rules could not be confirmed. Check the file or connection and retry.')} {error}</p> : null}
    {!loading && rules === null ? <div className="g2-settings-actions"><Button size="sm" variant="secondary" onClick={() => setReload(value => value + 1)}>{t('Retry')}</Button></div> : null}
    {rules !== null ? <>
      {rules.map((rule, index) => <div key={rule.id} className="g2-permission-rules__row">
        <Input aria-label={`${t('Command pattern')} ${index + 1}`} value={rule.pattern} disabled={saving}
          placeholder="^git push" onChange={event => edit(rules.map(item => item.id === rule.id ? { ...item, pattern: event.target.value } : item))} />
        <G2Select ariaLabel={`${t('Rule action')} ${index + 1}`} value={rule.action} disabled={saving}
          options={[{ value: 'allow', label: t('Rule: allow') }, { value: 'ask', label: t('Rule: ask') }, { value: 'deny', label: t('Rule: deny') }]}
          onChange={value => edit(rules.map(item => item.id === rule.id ? { ...item, action: value as PermissionRule['action'] } : item))} />
        <div className="g2-permission-rules__controls">
          <IconButton label={t('Move rule up')} disabled={saving || index === 0} onClick={() => move(index, -1)}><YunbaoIcon name="expand_less" role="control" /></IconButton>
          <IconButton label={t('Move rule down')} disabled={saving || index === rules.length - 1} onClick={() => move(index, 1)}><YunbaoIcon name="expand_more" role="control" /></IconButton>
          <IconButton label={t('Delete rule')} disabled={saving} onClick={() => edit(rules.filter(item => item.id !== rule.id))}><YunbaoIcon name="delete" role="control" /></IconButton>
        </div>
      </div>)}
      <div className="g2-settings-actions">
        <Button size="sm" variant="secondary" disabled={saving} onClick={() => edit([...rules, { id: nextId.current++, pattern: '', action: 'ask' }])}>{t('Add rule')}</Button>
        <Button size="sm" disabled={!dirty || rules.some(rule => !rule.pattern.trim())} loading={saving} onClick={() => void save()}>{t('Save rules')}</Button>
      </div>
      {saved ? <p className="g2-settings-hint" role="status">{t('Rules saved')}</p> : null}
    </> : null}
  </section>;
}
