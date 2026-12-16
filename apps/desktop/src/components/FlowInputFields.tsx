import { useId } from 'react';
import type { FlowInputSchema } from '@yunbao/workstation-shared-types';
import { initialFlowInput } from '../services/expertFlowPreparation';
import { Input } from './ui/Input';
import { Checkbox } from './ui/Checkbox';
import { Button } from './ui/Button';

/** Field behavior adapted from Pragma 5232703 SchemaInputForm (AGPL-3.0).
 * Uses Yunbao controls; authoritative schema validation stays in the SDK. */
export function FlowInputFields({ schema, value, onChange, disabled = false, path = '输入' }: {
  schema: FlowInputSchema; value: unknown; onChange: (value: unknown) => void; disabled?: boolean; path?: string;
}) {
  const id = useId();
  if (schema.type === 'object') {
    const record = value as Record<string, unknown>;
    return <div className="g2-flow-input-fields">{Object.entries(schema.properties).map(([name, field]) => {
      const required = schema.required?.includes(name);
      const included = Object.hasOwn(record, name);
      return <fieldset className="g2-flow-input-field" key={name}>
        <legend>{name}{required ? <small> · 必填</small> : null}</legend>
        {field.description ? <p className="g2-expert-muted">{field.description}</p> : null}
        {!required ? <Checkbox checked={included} disabled={disabled} onCheckedChange={checked => {
          const next = { ...record };
          if (checked) next[name] = initialFlowInput(field); else delete next[name];
          onChange(next);
        }}>填写 {name}（可选）</Checkbox> : null}
        {required || included ? <FlowInputFields schema={field} value={record[name]} disabled={disabled}
          path={`${path}.${name}`} onChange={next => onChange({ ...record, [name]: next })} /> : null}
      </fieldset>;
    })}</div>;
  }
  if (schema.type === 'array') {
    const items = value as unknown[];
    return <div className="g2-flow-input-fields">
      {items.map((item, index) => <div className="g2-flow-array-item" key={index}>
        <FlowInputFields schema={schema.items} value={item} path={`${path}[${index + 1}]`} disabled={disabled}
          onChange={next => onChange(items.map((current, position) => position === index ? next : current))} />
        <Button size="sm" variant="ghost" disabled={disabled} aria-label={`移除 ${path} 第 ${index + 1} 项`}
          onClick={() => onChange(items.filter((_, position) => position !== index))}>移除</Button>
      </div>)}
      <Button size="sm" variant="secondary" disabled={disabled} onClick={() => onChange([...items, initialFlowInput(schema.items)])}>添加 {path} 项</Button>
    </div>;
  }
  if (schema.type === 'boolean') return <Checkbox id={id} aria-label={path} disabled={disabled} checked={value === true}
    onCheckedChange={onChange}>{value === true ? '是' : '否'}</Checkbox>;
  if (schema.type === 'number' || schema.type === 'integer') return <Input id={id} aria-label={path} disabled={disabled}
    type="number" required step={schema.type === 'integer' ? 1 : 'any'} value={value as string | number}
    onChange={event => onChange(event.target.value === '' ? '' : Number(event.target.value))} />;
  return <Input id={id} aria-label={path} disabled={disabled} value={value as string} onChange={event => onChange(event.target.value)} />;
}
