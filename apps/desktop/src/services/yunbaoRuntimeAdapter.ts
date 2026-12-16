import type { YunbaoRunSnapshot } from '../types';
import { decodeClutchRuntime, decodeClutchHistory } from './clutchRuntimeDecoder';
import { reduceYunbaoRunSnapshot, materializeYunbaoHistory } from './yunbaoRunSnapshotReducer';

/**
 * Public compatibility facade. Clutch fields are decoded once, then the sole
 * Yunbao reducer owns canonical order/lifecycle. Passing the previous snapshot
 * lets the reducer reject stale cumulative stream replays without adding a
 * second Store or subscription.
 */
export function adaptClutchStateToYunbaoRunSnapshot(
  state: Parameters<typeof decodeClutchRuntime>[0],
  previous: YunbaoRunSnapshot | null = null,
): YunbaoRunSnapshot {
  return reduceYunbaoRunSnapshot(decodeClutchRuntime(state), previous);
}

/** One bounded memo per original RuntimePort; never a second state owner. */
export function createClutchStateAdapter() {
  type Source = Parameters<typeof decodeClutchRuntime>[0];
  let cached: {runId: string; messages: Source['messages']; hybrid: Source['hybrid_executions'];
    decoded: ReturnType<typeof decodeClutchHistory>; canonical: ReturnType<typeof materializeYunbaoHistory>} | null = null;
  return (state: Source, previous: YunbaoRunSnapshot | null = null): YunbaoRunSnapshot => {
    if (!cached || cached.runId !== state.run_id || cached.messages !== state.messages
      || cached.hybrid !== state.hybrid_executions) {
      const decoded = decodeClutchHistory(state);
      cached = {runId: state.run_id, messages: state.messages, hybrid: state.hybrid_executions,
        decoded, canonical: materializeYunbaoHistory(decoded.messages, state.run_id)};
    }
    return reduceYunbaoRunSnapshot(decodeClutchRuntime(state, cached.decoded), previous, cached.canonical);
  };
}
