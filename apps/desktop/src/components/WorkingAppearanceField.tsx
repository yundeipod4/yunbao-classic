import { useContext, useState } from 'react';
import type { WorkingMascotPreference } from '../services/themeApi';
import { WorkingAppearanceContext } from './WorkingAppearanceContext';
import { useLanguage } from './LanguageContext';
import { WorkingIndicator } from './chat/WorkingIndicator';
import { Field } from './ui/Field';
import { SegmentedControl } from './ui/SegmentedControl';

export function WorkingAppearanceField({ onSave }: {
  onSave: (value: WorkingMascotPreference) => Promise<void>;
}) {
  const value = useContext(WorkingAppearanceContext);
  const { t } = useLanguage();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (next: WorkingMascotPreference) => {
    setSaving(true);
    setError(null);
    try {
      // AppGate updates the shared preference only after persistence succeeds.
      await onSave(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Field className="working-appearance-field" label={t('Working appearance')}
      hint={t('Only changes the working indicator, not your avatar or task status.')}>
      <SegmentedControl<WorkingMascotPreference['shape']>
        ariaLabel={t('Working appearance')} value={value.shape} disabled={saving}
        options={[
          { id: 'square', label: t('Blue square') },
          { id: 'cloud', label: t('Micro cloud arch') },
          { id: 'tuft', label: t('Floating tuft') },
        ]}
        onChange={shape => { void save({ ...value, shape }); }}
      />
      {value.shape !== 'square' && (
        <SegmentedControl<WorkingMascotPreference['palette']>
          ariaLabel={t('Mascot palette')} value={value.palette} disabled={saving}
          options={[
            { id: 'milk', label: t('Milk') },
            { id: 'night', label: t('Starry night') },
            { id: 'coral', label: t('Coral') },
          ]}
          onChange={palette => { void save({ ...value, palette }); }}
        />
      )}
      <div className="working-appearance-field__preview" aria-hidden="true">
        <WorkingIndicator state="working" label={t('Working…')} />
      </div>
      {saving && <span role="status" className="g2-field__hint">{t('Saving…')}</span>}
      {error && <span role="alert" className="g2-field__error">{error}</span>}
    </Field>
  );
}
