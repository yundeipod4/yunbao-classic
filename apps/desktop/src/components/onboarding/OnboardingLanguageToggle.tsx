import { useLanguage } from '../LanguageContext';
import { SegmentedControl } from '../ui/SegmentedControl';

export function OnboardingLanguageToggle() {
  const { language, setLanguage } = useLanguage();

  return (
    <SegmentedControl
      value={language}
      ariaLabel="Language"
      options={[
        { id: 'en', label: 'English' },
        { id: 'zh', label: '中文' },
      ]}
      onChange={setLanguage}
    />
  );
}
