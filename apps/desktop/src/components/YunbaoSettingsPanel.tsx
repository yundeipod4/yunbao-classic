import { useEffect, useState } from 'react';
import { useLanguage } from './LanguageContext';
import { YunbaoIcon } from './ui/YunbaoIcon';
import { CTYUN_SCENARIOS } from '../services/ctyunScenarios';
import {
  loadCtyunWorkspacePreferences,
  saveCtyunWorkspacePreferences,
} from '../services/ctyunWorkspacePreferences';
import { fetchPetSettings, savePetSettings, type PetSettings } from '../services/yunbaoApi';
import { YunbaoFormPicker } from './YunbaoFormPicker';
import { Button } from './ui/Button';
import { Field } from './ui/Field';
import { G2Select } from './ui/G2Select';
import { IconButton } from './ui/IconButton';
import { Input } from './ui/Input';
import { SegmentedControl } from './ui/SegmentedControl';
import { Switch } from './ui/Switch';

/** 云宝设置分区：天翼云场景 + AK/SK（工作台侧）+ 桌宠/灵动岛/音效（写入内嵌桌宠，保存即重启生效）。 */

const PET_SIZE_PRESETS = [0.7, 0.85, 1.0, 1.2, 1.5];
const ISLAND_MODES = [
  { id: 'auto', name: '自动' },
  { id: 'notch', name: '刘海' },
  { id: 'floating', name: '浮动' },
  { id: 'mini', name: '迷你' },
];
const SOUND_EVENTS: { key: string; name: string }[] = [
  { key: 'voiceStartSound', name: '开始语音' },
  { key: 'voiceFinishSound', name: '回复完成' },
  { key: 'dragInSound', name: '拖入文件' },
  { key: 'sendSound', name: '发送消息' },
  { key: 'errorSound', name: '出错提示' },
];
const SOUND_OPTIONS = ['', 'Funk', 'Glass', 'Pop', 'Hero', 'Basso', 'Ping', 'Tink', 'Submarine', 'Purr'];
const soundLabel = (v: string) => (v === '' ? '静音' : v);

export function YunbaoSettingsPanel() {
  const { t } = useLanguage();
  const [initialWorkspacePreferences] = useState(loadCtyunWorkspacePreferences);
  const [scenario, setScenario] = useState(initialWorkspacePreferences.scenarioId);
  const [ak, setAk] = useState(initialWorkspacePreferences.accessKey);
  const [sk, setSk] = useState(initialWorkspacePreferences.secretKey);
  const [showSk, setShowSk] = useState(false);
  const [saved, setSaved] = useState(false);
  const [savingWorkspace, setSavingWorkspace] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);

  // 内嵌桌宠设置（defaults 域）：加载现值 → 本地编辑 → 保存时写回并重启桌宠
  const [pet, setPet] = useState<PetSettings>({});
  const [soundDefaults, setSoundDefaults] = useState<Record<string, string>>({});
  const [petEdits, setPetEdits] = useState<PetSettings>({});
  const petDirty = Object.keys(petEdits).length > 0;
  const [petSaving, setPetSaving] = useState(false);
  const [petMessage, setPetMessage] = useState<string | null>(null);

  const [petLoad, setPetLoad] = useState<'loading' | 'ready' | 'unavailable' | 'error'>('loading');
  const [petAttempt, setPetAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setPetLoad('loading');
    fetchPetSettings()
      .then((r) => {
        if (!active) return;
        if (r.available === false) {
          setPetLoad('unavailable');
          return;
        }
        setPet(r.settings);
        setSoundDefaults(r.sound_defaults);
        setPetLoad('ready');
      })
      .catch(() => { if (active) setPetLoad('error'); });
    return () => { active = false; };
  }, [petAttempt]);

  const setPetKey = (key: string, value: string | number | boolean) => {
    setPet((prev) => ({ ...prev, [key]: value }));
    setPetEdits((prev) => ({ ...prev, [key]: value }));
  };

  const savePet = async () => {
    setPetSaving(true);
    setPetMessage(null);
    try {
      await savePetSettings(petEdits, true);
      setPetEdits((current) => Object.fromEntries(
        Object.entries(current).filter(([key, value]) => petEdits[key] !== value),
      ));
      setPetMessage(t('Saved. Companion pet restarted to apply.'));
    } catch (err) {
      setPetMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setPetSaving(false);
      setTimeout(() => setPetMessage(null), 4000);
    }
  };

  const save = async () => {
    setSavingWorkspace(true);
    setSaved(false);
    setWorkspaceError(null);
    try {
      const next = await saveCtyunWorkspacePreferences({
        scenarioId: scenario,
        accessKey: ak,
        secretKey: sk,
      });
      setScenario(next.scenarioId);
      setAk(next.accessKey);
      setSk(next.secretKey);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (error) {
      setWorkspaceError(error instanceof Error ? error.message : String(error));
    } finally {
      setSavingWorkspace(false);
    }
  };

  return (
    <div
      className="g2-settings-panel g2-ctyun-settings"
      data-surface-contract="agent-settings"
    >
      <section className="g2-settings-section">
        <h3 className="g2-settings-section__title">{t('Tianyi Cloud Workspace')}</h3>

        <div className="g2-settings-row">
          <span className="g2-settings-row__label">
            <span>{t('Tianyi Cloud Scenario')}</span>
            <span className="g2-settings-hint">
              {t('Injected as system prompt for the active engine.')}
            </span>
          </span>
          <G2Select
            value={scenario}
            onChange={(value) => setScenario(String(value))}
            options={CTYUN_SCENARIOS.map((item) => ({
              value: item.id,
              label: item.name,
            }))}
            ariaLabel={t('Tianyi Cloud Scenario')}
            className="g2-ctyun-settings__select"
          />
        </div>

        <div className="g2-settings-row g2-ctyun-settings__credentials-row">
          <span className="g2-settings-row__label">
            <span>{t('Tianyi Cloud Credentials (AK/SK)')}</span>
            <span className="g2-settings-hint">{t('Stored locally on this machine only.')}</span>
          </span>
          <div className="g2-ctyun-settings__credentials">
            <Field label="Access Key">
              <Input
                value={ak}
                autoComplete="off"
                onChange={(event) => setAk(event.target.value)}
              />
            </Field>
            <Field label="Secret Key">
              <div className="g2-ctyun-settings__secret">
                <Input
                  className="g2-credential-secret-input"
                  type={showSk ? 'text' : 'password'}
                  value={sk}
                  autoComplete="off"
                  onChange={(event) => setSk(event.target.value)}
                />
                <IconButton
                  size="sm"
                  className="g2-secret-input-toggle"
                  label={showSk ? t('Hide Secret Key') : t('Show Secret Key')}
                  onClick={() => setShowSk((visible) => !visible)}
                >
                  <YunbaoIcon name={showSk ? 'visibility_off' : 'visibility'} role="control" />
                </IconButton>
              </div>
            </Field>
          </div>
        </div>

        <div className="g2-settings-actions">
          <Button
            variant="primary"
            size="sm"
            loading={savingWorkspace}
            onClick={() => void save()}
          >
            {t('Save')}
          </Button>
          {saved ? <span className="g2-ctyun-settings__status is-success">{t('Saved')}</span> : null}
          {workspaceError ? (
            <span className="g2-ctyun-settings__status is-error" role="alert">
              {workspaceError}
            </span>
          ) : null}
        </div>
      </section>

      <section className="g2-settings-section">
        <h3 className="g2-settings-section__title">{t('Companion Pet Settings')}</h3>
        {petLoad === 'loading' ? <p role="status" className="g2-settings-hint">{t('Loading...')}</p>
        : petLoad === 'unavailable' ? <p className="g2-settings-hint">
          {t('Open the macOS app with the embedded companion to change these settings.')}
        </p> : petLoad === 'error' ? (
          <div className="g2-settings-actions">
            <span className="g2-ctyun-settings__status is-error" role="alert">{t('Could not load companion settings')}</span>
            <Button size="sm" onClick={() => setPetAttempt(n => n + 1)}>{t('Retry')}</Button>
          </div>
        ) : <>
          <p className="g2-settings-hint">
            {t('Applies to the embedded desktop pet. Saving restarts the pet to take effect.')}
          </p>

          <div className="g2-ctyun-settings__gallery">
            <div className="g2-settings-row__label">
              <span>{t('Island avatar')}</span>
            </div>
            <YunbaoFormPicker
              selected={typeof pet.ctyunForm === 'string' ? pet.ctyunForm : 'base'}
              onChoose={form => setPetKey('ctyunForm', form.id)}
            />
          </div>

          <div className="g2-settings-row">
            <span className="g2-settings-row__label">{t('Pet size')}</span>
            <G2Select
              value={Number(pet.petWalkSizeScale ?? 1)}
              onChange={(value) => setPetKey('petWalkSizeScale', Number(value))}
              options={PET_SIZE_PRESETS.map((value) => ({
                value,
                label: `${Math.round(value * 100)}%`,
              }))}
              ariaLabel={t('Pet size')}
              size="sm"
              className="g2-ctyun-settings__select"
            />
          </div>

          <div className="g2-settings-row">
            <span className="g2-settings-row__label">{t('Pet position')}</span>
            <SegmentedControl
              value={String(pet.ctyunPetPosition ?? 'top')}
              options={[
                { id: 'top', label: t('Below notch') },
                { id: 'bottom', label: t('Bottom') },
              ]}
              ariaLabel={t('Pet position')}
              onChange={(value) => setPetKey('ctyunPetPosition', value)}
            />
          </div>

          <div className="g2-settings-row">
            <span className="g2-settings-row__label">{t('Dynamic Island')}</span>
            <SegmentedControl
              value={String(pet.HermesPetDisplayMode ?? 'auto')}
              options={ISLAND_MODES.map((mode) => ({ id: mode.id, label: mode.name }))}
              ariaLabel={t('Dynamic Island')}
              onChange={(value) => setPetKey('HermesPetDisplayMode', value)}
            />
          </div>

          {[
            { key: 'companionFocusMode', name: '专注模式（暂停自动展示、摘要与被动声音）', def: false },
            { key: 'quietMode', name: t('Reduce companion motion'), def: false },
            { key: 'systemStatsEnabled', name: t('System stats panel'), def: true },
            { key: 'islandHubApps', name: t('Apps hub'), def: true },
            { key: 'userIntentEnabled', name: t('Intent awareness'), def: false },
          ].map((toggle) => (
            <div key={toggle.key} className="g2-settings-row">
              <span className="g2-settings-row__label">{toggle.name}</span>
              <Switch
                checked={Boolean(pet[toggle.key] ?? toggle.def)}
                label={toggle.name}
                onCheckedChange={(checked) => setPetKey(toggle.key, checked)}
              />
            </div>
          ))}
        </>}
      </section>

      <section className="g2-settings-section">
        <h3 className="g2-settings-section__title">{t('Sounds')}</h3>
        {SOUND_EVENTS.map((event) => (
          <div key={event.key} className="g2-settings-row">
            <span className="g2-settings-row__label">{event.name}</span>
            <G2Select
              value={String(pet[event.key] ?? '__default__')}
              onChange={(value) => setPetKey(event.key, String(value))}
              options={[
                ...(pet[event.key] == null ? [{
                  value: '__default__',
                  label: soundDefaults[event.key] === undefined
                    ? '默认（尚未读取）' : `默认（${soundLabel(soundDefaults[event.key])}）`,
                  disabled: true,
                }] : []),
                ...(typeof pet[event.key] === 'string' && !SOUND_OPTIONS.includes(String(pet[event.key]))
                  ? [{ value: String(pet[event.key]), label: String(pet[event.key]) }] : []),
                ...SOUND_OPTIONS.map((option) => ({
                value: option,
                label: soundLabel(option),
              }))]}
              ariaLabel={event.name}
              size="sm"
              className="g2-sound-select"
            />
          </div>
        ))}

        <div className="g2-settings-actions">
          <Button
            variant="primary"
            size="sm"
            loading={petSaving}
            disabled={!petDirty}
            onClick={() => void savePet()}
          >
            {t('Save & restart pet')}
          </Button>
          {petMessage ? <span role="status" className="g2-ctyun-settings__status">{petMessage}</span> : null}
        </div>
      </section>
    </div>
  );
}
