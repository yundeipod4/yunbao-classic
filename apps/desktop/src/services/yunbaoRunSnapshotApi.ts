import type { YunbaoRunSnapshot } from '../types';
import { yunbaoRuntimePort } from './yunbaoRuntimeComposition';
import type { YunbaoRuntimePort } from './yunbaoRuntimePort';

/**
 * Read-only Runtime boundary for UI consumers outside the active run. Concrete
 * transport fetching and adaptation stay in the selected Runtime driver.
 */
export async function fetchYunbaoRunSnapshot(
  runId: string,
  port: YunbaoRuntimePort = yunbaoRuntimePort,
): Promise<YunbaoRunSnapshot> {
  return port.commands.readRunSnapshot(runId);
}
