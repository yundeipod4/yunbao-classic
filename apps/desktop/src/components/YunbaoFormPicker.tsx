import { YUNBAO_FORMS, type YunbaoForm } from '../assets/forms';
import { G2IconGlyph } from './ui/G2IconGlyph';

interface Props {
  selected: string | null;
  disabled?: boolean;
  onChoose: (form: YunbaoForm) => void;
}

/** Profile changes save immediately. Island changes stay in the settings draft. */
export function YunbaoFormPicker({ selected, disabled, onChoose }: Props) {
  return (
    <div className="g2-settings-avatar-grid">
      {YUNBAO_FORMS.map(form => (
        <button
          key={form.id}
          type="button"
          className="g2-settings-avatar-choice"
          title={form.name}
          aria-pressed={selected === form.id}
          disabled={disabled}
          onClick={() => onChoose(form)}
        >
          <img src={form.src} alt={form.name} draggable={false} />
          {selected === form.id && (
            <span className="g2-settings-avatar-check" aria-hidden="true">
              <G2IconGlyph name="check" size={11} />
            </span>
          )}
        </button>
      ))}
    </div>
  );
}
