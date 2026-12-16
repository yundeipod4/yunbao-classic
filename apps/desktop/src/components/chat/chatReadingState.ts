import { createContext, createElement, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from 'react';
import type { YunbaoRunSnapshot } from '../../types';

type ReadingEntry = { source: string | undefined; ownerSource?: string; value: unknown };
type BlockReading = Map<string, ReadingEntry>;
type RunReading = Map<string, BlockReading>;
/** View-only values. Source references invalidate a leaf; they are never used
 * to render, replay or reconstruct messages. App owns this map's lifetime. */
export type ChatReadingMemory = Map<string, RunReading>;

/** Only an acknowledged removal clears reading state. History window eviction,
 * a connection gap or switching routes is not a deletion. */
export function forgetChatReadingMessages(memory: ChatReadingMemory, runId: string,
  removedMessageIds: readonly string[], turns: YunbaoRunSnapshot['turns']) {
  const run = memory.get(runId);
  if (!run) return;
  const removed = new Set(removedMessageIds);
  for (const id of removed) {
    run.delete(`fold:${id}`);
    run.delete(`body:${id}`);
  }
  for (const turn of turns) {
    if (turn.messageIds.every(id => removed.has(id))) run.delete(`fold:ordered:${turn.turnId}`);
    for (const block of turn.blocks) {
      if (!removed.has(block.messageId)) continue;
      run.delete(block.blockId);
      run.delete(`activity:${block.blockId}`);
      if (block.kind === 'tool') run.delete('id' in block.payload ? block.payload.id : block.payload.toolStepId);
    }
  }
}
type ReadingContext = { run: RunReading; runId: string; blockId: string; prefix: string; ownerSource?: string };
const Context = createContext<ReadingContext | null>(null);

export function ChatReadingProvider({ memory, runId, children }: {
  memory: ChatReadingMemory; runId: string; children: ReactNode;
}) {
  const value = useMemo(() => {
    let run = memory.get(runId);
    if (!run) { run = new Map(); memory.set(runId, run); }
    return {run, runId, blockId: 'view', prefix:''};
  }, [memory, runId]);
  return createElement(Context.Provider, {value}, children);
}

/** Canonical block IDs are run-wide, independent of fold/group/DOM placement. */
export function ChatReadingScope({ blockId, children }: {blockId: string; children: ReactNode}) {
  const parent = useContext(Context);
  const value = useMemo(() => parent ? {...parent, blockId, prefix:'', ownerSource:undefined} : null, [parent, blockId]);
  return createElement(Context.Provider, {value, key: `${parent?.runId}:${blockId}`}, children);
}

/** A product card can render its own Markdown inside a canonical text block. */
export function ChatReadingBranch({name, source, children}: {name: string; source: string; children: ReactNode}) {
  const parent = useContext(Context);
  const value = useMemo(() => parent ? {...parent, prefix:`${parent.prefix}${name}/`, ownerSource:source} : null, [parent, name, source]);
  return createElement(Context.Provider, {value}, children);
}

function blockReading(context: ReadingContext | null): BlockReading | undefined {
  if (!context) return undefined;
  let block = context.run.get(context.blockId);
  if (!block) { block = new Map(); context.run.set(context.blockId, block); }
  return block;
}

/** React remains the live state owner; this is its remount snapshot only. */
export function useChatReadingState<T>(key: string, initial: T | (() => T), source?: string): [T, Dispatch<SetStateAction<T>>] {
  const context = useContext(Context);
  key = `${context?.prefix ?? ''}${key}`;
  const memory = blockReading(context);
  const ownerSource = context?.ownerSource;
  const initialValue = () => {
    const saved = memory?.get(key);
    return saved && saved.source === source && saved.ownerSource === ownerSource ? saved.value as T
      : typeof initial === 'function' ? (initial as () => T)() : initial;
  };
  const [state, setState] = useState(() => ({memory, key, source, ownerSource, value: initialValue()}));
  if (state.memory !== memory || state.key !== key || state.source !== source || state.ownerSource !== ownerSource) {
    // Cumulative output keeps the reader's live choices. Exact source matching
    // is for remount restoration, not for clearing controls on every delta.
    const unchangedOrAppend = (before: string | undefined, after: string | undefined) =>
      before === after || (typeof before === 'string' && typeof after === 'string' && after.startsWith(before));
    // The existing Markdown reconciler may keep a product instance while its
    // sibling ordinal moves. Preserve that instance, never another card's cache.
    const retained = state.memory === memory && unchangedOrAppend(state.source, source)
      && unchangedOrAppend(state.ownerSource, ownerSource);
    setState({memory, key, source, ownerSource, value: retained ? state.value : initialValue()});
  }
  useLayoutEffect(() => {
    memory?.set(key, {source, ownerSource, value: state.value});
  }, [memory, key, source, ownerSource, state.value]);
  const setValue = useCallback<Dispatch<SetStateAction<T>>>(update => {
    setState(current => {
      const value = typeof update === 'function' ? (update as (value: T) => T)(current.value) : update;
      return Object.is(value, current.value) ? current : {...current, value};
    });
  }, []);
  return [state.value, setValue];
}

/** Save while the actual scroll target is mounted. Hidden/zero-sized targets
 * must not overwrite a useful position with the collapse animation's zero. */
export function useChatReadingScroll<T extends HTMLElement>(ref: RefObject<T | null>, key: string, source?: string) {
  const context = useContext(Context);
  key = `${context?.prefix ?? ''}${key}`;
  const memory = blockReading(context);
  const ownerSource = context?.ownerSource;
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || !memory) return;
    const saved = memory.get(key);
    const position = saved?.source === source && saved.ownerSource === ownerSource ? saved.value as {top: number; left: number} : undefined;
    let restored = !position;
    const visible = () => node.clientHeight > 0 && node.clientWidth > 0 && !node.closest('[inert],[hidden]');
    const restore = () => {
      if (restored || !visible()) return;
      node.scrollTop = position!.top; node.scrollLeft = position!.left;
      restored = true;
    };
    const save = () => {
      if (visible() && restored) memory.set(key, {source, ownerSource, value:{top:node.scrollTop, left:node.scrollLeft}});
    };
    const observer = new ResizeObserver(restore);
    observer.observe(node);
    // Opening an inert fold can leave the scroll target's own size unchanged.
    // Observe only the hidden ancestors present at mount, not the whole feed.
    const visibility = new MutationObserver(restore);
    for (let parent = node.parentElement; parent; parent = parent.parentElement) {
      if (parent.matches('[inert],[hidden]')) visibility.observe(parent, {attributes:true, attributeFilter:['inert','hidden']});
    }
    restore();
    // A retained product may acquire a new sibling key without another scroll
    // event. Record its current position before a later inert fold hides it.
    save();
    node.addEventListener('scroll', save, {passive:true});
    return () => { save(); observer.disconnect(); visibility.disconnect(); node.removeEventListener('scroll', save); };
  }, [memory, key, source, ownerSource, ref]);
}

/** Per-tool disclosure survives ActivityRun regrouping, not just remounting
 * the exact old group. It does not change the tool's execution state. */
export function useToolReadingSnapshots() {
  const context = useContext(Context);
  return useMemo(() => ({
    read(id: string): {open: boolean; autoOpened: boolean} | undefined {
      return context?.run.get(id)?.get('disclosure')?.value as {open: boolean; autoOpened: boolean} | undefined;
    },
    write(id: string, open: boolean, autoOpened: boolean) {
      blockReading(context ? {...context, blockId:id} : null)?.set('disclosure', {source:undefined, value:{open, autoOpened}});
    },
  }), [context?.run]);
}

export function useLocalChatReadingMemory(): ChatReadingMemory {
  return useRef<ChatReadingMemory>(new Map()).current;
}
