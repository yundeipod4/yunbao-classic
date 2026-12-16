import {
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { G2IconGlyph } from '../ui/G2IconGlyph';
import { G2Spinner } from '../ui/G2Spinner';
import { IconButton } from '../ui/IconButton';
import { Input } from '../ui/Input';

export interface G2ModelPickerOption {
  id: string;
  label: string;
  provider: string;
  contextWindow?: number;
  capabilities?: string[];
  available?: boolean;
}

export interface G2ModelPickerProps {
  models: G2ModelPickerOption[];
  currentId?: string;
  starredIds: string[];
  loading?: boolean;
  unavailable?: boolean;
  onSelect: (modelId: string) => void;
  onToggleStar: (modelId: string) => void;
  onClose: () => void;
}

function normalized(value: string): string {
  return value.trim().toLocaleLowerCase();
}

/** Present a Runtime-owned context value with the fixed G2 compact notation. */
export function formatG2ModelContext(value?: number): string {
  if (!value || value <= 0) return '';
  const compactDecimal = (number: number) => {
    const fixed = number.toFixed(1);
    return fixed.endsWith('.0') ? fixed.slice(0, -2) : fixed;
  };
  if (value >= 1024 * 1024) return `${compactDecimal(value / (1024 * 1024))}M`;
  if (value >= 1024) {
    const kibibytes = value / 1024;
    return `${kibibytes >= 100 ? Math.round(kibibytes) : compactDecimal(kibibytes)}k`;
  }
  return String(value);
}

/** Filter only the supplied Runtime projection; this component never owns a catalog. */
export function filterG2ModelPickerOptions(
  models: G2ModelPickerOption[],
  query: string,
  provider: string,
): G2ModelPickerOption[] {
  const needle = normalized(query);
  const providerNeedle = normalized(provider);
  return models.filter((model) => {
    if (providerNeedle !== 'all' && normalized(model.provider) !== providerNeedle) return false;
    if (!needle) return true;
    return [model.id, model.label, model.provider]
      .some((value) => normalized(value).includes(needle));
  });
}

/** Current dist-web ModelPicker presentation over Yunbao Runtime data. */
export function G2ModelPicker({
  models,
  currentId,
  starredIds,
  loading = false,
  unavailable = false,
  onSelect,
  onToggleStar,
  onClose,
}: G2ModelPickerProps) {
  const [query, setQuery] = useState('');
  const [provider, setProvider] = useState('all');
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const providers = useMemo(
    () => Array.from(new Set(models.map((model) => model.provider).filter(Boolean))),
    [models],
  );
  const filtered = useMemo(
    () => {
      const matches = filterG2ModelPickerOptions(models, query, provider);
      if (provider !== 'all') return matches;
      return matches
        .map((model, index) => ({ model, index, starred: starredIds.includes(model.id) }))
        .sort((left, right) => Number(right.starred) - Number(left.starred) || left.index - right.index)
        .map(({ model }) => model);
    },
    [models, provider, query, starredIds],
  );

  useEffect(() => setActiveIndex(0), [provider, query]);

  const focusIndex = (index: number) => {
    if (filtered.length === 0) return;
    const next = Math.min(Math.max(index, 0), filtered.length - 1);
    setActiveIndex(next);
    window.requestAnimationFrame(() => {
      listRef.current
        ?.querySelector<HTMLElement>(`[data-model-index="${next}"]`)
        ?.scrollIntoView({ block: 'nearest' });
    });
  };

  const selectModel = (model: G2ModelPickerOption) => {
    if (model.available === false) return;
    onSelect(model.id);
    onClose();
  };

  useEffect(() => {
    const onPickerKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        focusIndex(activeIndex + 1);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        focusIndex(activeIndex - 1);
      } else if (event.key === 'Enter') {
        const model = filtered[activeIndex];
        if (model) {
          event.preventDefault();
          selectModel(model);
        }
      }
    };
    document.addEventListener('keydown', onPickerKeyDown);
    return () => document.removeEventListener('keydown', onPickerKeyDown);
  });

  return (
    <Dialog
      title="切换模型"
      purpose="model-picker"
      size="xl"
      height="fixed"
      closeOnEsc={false}
      onClose={onClose}
    >
      <div className="mp" data-ui-owner="model-picker">
        <div className="search-wrap">
          <Input
            autoFocus
            value={query}
            placeholder="搜索模型或提供商…"
            aria-label="搜索模型"
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>

        {providers.length > 1 ? (
          <div className="tab-strip" aria-label="模型提供商">
            {['all', ...providers].map((item) => (
              <Button
                key={item}
                variant={provider === item ? 'secondary' : 'ghost'}
                size="sm"
                onClick={() => setProvider(item)}
              >
                {item === 'all' ? '全部' : item}
              </Button>
            ))}
          </div>
        ) : null}

        {loading ? (
          <div className="state-row">
            <G2Spinner size="sm" aria-hidden />
            <span>加载模型中…</span>
          </div>
        ) : unavailable ? (
          <div className="state-row unavail">
            <G2IconGlyph name="warning" size={20} aria-hidden />
            <span>daemon 暂不支持模型列表</span>
          </div>
        ) : (
          <div ref={listRef} className="model-list" role="listbox" aria-label="模型">
            {filtered.map((model, index) => {
              const selected = model.id === currentId;
              const starred = starredIds.includes(model.id);
              const unavailable = model.available === false;
              const context = formatG2ModelContext(model.contextWindow);
              return (
                <div
                  key={model.id}
                  role="option"
                  aria-selected={selected}
                  aria-disabled={unavailable || undefined}
                  data-model-index={index}
                  className={`model-row${selected ? ' is-current' : ''}${index === activeIndex ? ' is-selected' : ''}`}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => selectModel(model)}
                >
                  <span className="check">
                    {selected ? <G2IconGlyph name="check" size={14} aria-hidden /> : null}
                  </span>
                  <span className="model-main">
                    <span className="model-name">{model.label || model.id}</span>
                    <span className="model-id">{model.id}</span>
                    {model.capabilities?.length ? (
                      <span className="caps">
                        {model.capabilities.map((capability) => (
                          <Badge key={capability} variant="info" size="sm">
                            {capability}
                          </Badge>
                        ))}
                      </span>
                    ) : null}
                  </span>
                  <span className="model-provider">{model.provider}</span>
                  {context ? <span className="model-ctx">{context} ctx</span> : null}
                  <IconButton
                    size="sm"
                    label={starred ? '取消收藏' : '添加到收藏'}
                    data-starred={starred ? 'true' : 'false'}
                    onClick={(event) => {
                      event.stopPropagation();
                      onToggleStar(model.id);
                    }}
                  >
                    <G2IconGlyph name={starred ? 'star' : 'star-outline'} size={16} aria-hidden />
                  </IconButton>
                </div>
              );
            })}
            {filtered.length === 0 ? (
              <div className="empty">
                {models.length === 0 ? 'daemon 未提供可选模型' : '无匹配模型'}
              </div>
            ) : null}
          </div>
        )}

        <div className="footer-hint" aria-hidden>↑↓ 导航 · Enter 选择 · Esc 关闭</div>
      </div>
    </Dialog>
  );
}
