import type { SkillActivationFrame } from '../types';
export function SkillActivationCard({
  activation,
  t,
}: {
  activation: SkillActivationFrame;
  t: (key: string) => string;
}) {
  return (
    <div
      data-testid="skill-activation-card"
      data-reference-component="skill-act"
      data-skill-source={activation.source}
      className="skill-act"
    >
      <div className="skill-act-head">
        <span className="skill-act-arrow" aria-hidden>▶</span>
        <span>{t('Activated skill')} {activation.name}</span>
      </div>
      {activation.args ? (
        <div className="skill-act-args">{activation.args}</div>
      ) : null}
    </div>
  );
}
