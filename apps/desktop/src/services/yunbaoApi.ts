/** 云宝功能 API（博物馆 / 云图 / 生成网页 / 桌宠设置）。数据源 = 工作台自己的存储。 */

import { SIDECAR_BASE as BASE, sidecarFetch, sidecarAuthedHttpUrl } from './sidecarUrl';
import type { TaskNoteCollection, TaskNoteExperience } from '@yunbao/workstation-shared-types';

export interface YunbaoArtifact {
  id: string;
  title: string;
  created_at: string;
  mode: string;
  path: string;
  /** #79 储藏间归属（空=在主馆）；只由用户拖入设定 */
  room?: string;
}

export type TaskNoteCollectionItem = Omit<TaskNoteCollection, 'content'> & {
  content_kind?: TaskNoteCollection['content']['kind'];
  experience?: Pick<TaskNoteExperience, 'selection_id' | 'reference'> & { kind?: string; scenario?: string; when_to_use?: string; excerpt?: string };
};
export type YunbaoMuseumArtifact = YunbaoArtifact | TaskNoteCollectionItem;
export const isTaskNoteArtifact = (item: YunbaoMuseumArtifact): item is TaskNoteCollectionItem => 'type' in item && item.type === 'task-note';
export type MuseumItemSelector = string | { artifact_id: string };
const museumSelector = (item: MuseumItemSelector) => typeof item === 'string' ? { path: item } : item;
export const museumItemSelector = (item: YunbaoMuseumArtifact): MuseumItemSelector => isTaskNoteArtifact(item) ? { artifact_id: item.id } : item.path;
export const museumItemKey = (item: MuseumItemSelector) => typeof item === 'string' ? item : `artifact:${item.artifact_id}`;

/** #79 储藏间（Image#175）：主题收纳间——用户创建、拖入才入间、主网格隐藏已入间。 */
export interface MuseumRoom {
  id: string;
  name: string;
  createdAt?: string;
}

export interface YunbaoImage {
  name: string;
  path: string;
  mtime: number;
}

export interface YunbaoConversation {
  id: string;
  title: string;
  mode: string;
  kind: string;
  created_at: number;
  updated_at: number;
  message_count: number;
  preview: string;
  starred: boolean;
  keywords: string[];
  open_count?: number; // 回访次数（显著度公式的金标准信号；memory.sqlite 提供）
  chain_id?: string;
  segment?: number;
  handoff_from?: string;
  branch_of?: string;
}

export interface ArtifactActivitySummary {
  running: number;
  latest_status: 'generating' | 'done' | 'error' | null;
  latest_updated_at: string | null;
  latest_message: string | null;
}

export type YunbaoGraphEdgeKind = 'topic' | 'handoff' | 'branch' | 'reference';

export interface YunbaoGraphEdge {
  from: string;
  to: string;
  weight: number;
  kind: YunbaoGraphEdgeKind;
}

export type YunbaoTopicEdge = Omit<YunbaoGraphEdge, 'kind'>;

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await sidecarFetch(`${BASE}${path}`, signal ? { signal } : undefined);
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { detail?: { message?: string } };
    throw new Error(body.detail?.message ?? `yunbao api failed (${response.status})`);
  }
  return response.json() as Promise<T>;
}

export interface MuseumExperienceQuery {
  kind: 'experience'; workspace_id?: string; unassociated?: boolean;
  query?: string; limit?: number; offset?: number;
}
export const fetchYunbaoMuseum = (options?: MuseumExperienceQuery, signal?: AbortSignal) => {
  const params = new URLSearchParams();
  if (options) for (const [key, value] of Object.entries(options)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const query = params.size ? `?${params}` : '';
  return getJson<{ artifacts: YunbaoMuseumArtifact[]; images: YunbaoImage[]; next_offset?: number | null }>(
    `/api/yunbao/museum${query}`, signal,
  );
};

export const fetchMuseumRooms = () => getJson<{ rooms: MuseumRoom[] }>('/api/yunbao/museum/rooms');

/** Image#196：进行中的网页生成任务数（左导航笔记图标呼吸联动） */
export const fetchArtifactActiveJobs = () => getJson<{ active: number }>('/api/yunbao/artifact/active-jobs');

export const fetchArtifactActivity = () =>
  getJson<ArtifactActivitySummary>('/api/yunbao/artifact/activity');

const postOk = async (url: string, body: unknown): Promise<boolean> => {
  const res = await sidecarFetch(`${BASE}${url}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).catch(() => null);
  return Boolean(res?.ok);
};

export const createMuseumRoom = (name: string) => postOk('/api/yunbao/museum/rooms', { name });
export const renameMuseumRoom = (id: string, name: string) => postOk('/api/yunbao/museum/rooms/rename', { id, name });
/** 删储藏间：里面的藏品退回主馆，不删藏品。 */
export const deleteMuseumRoom = (id: string) => postOk('/api/yunbao/museum/rooms/delete', { id });
/** 藏品入间/移出（room 空串=退回主馆）。 */
export const assignMuseumRoom = (item: MuseumItemSelector, room: string) => postOk('/api/yunbao/museum/assign', { ...museumSelector(item), room });

/** Image#174：藏品重命名（只改索引 title，文件/URL 不动）。 */
export const renameMuseumItem = async (item: MuseumItemSelector, title: string): Promise<boolean> => {
  const res = await sidecarFetch(`${BASE}/api/yunbao/museum/rename`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...museumSelector(item), title }),
  }).catch(() => null);
  return Boolean(res?.ok);
};

/** #59：sinceDays 时间窗（云宝四档 周7/月30/季90/全部0）。 */
export const fetchYunbaoGraph = (sinceDays = 90) =>
  getJson<{
    conversations: YunbaoConversation[];
    topic_edges: YunbaoTopicEdge[];
    edges: YunbaoGraphEdge[];
  }>(
    `/api/yunbao/graph?since_days=${sinceDays}`,
  );

/** #59/#44 星标：加星对话云图恒入不被显著度截断。 */
export const starConversation = async (runId: string, starred: boolean): Promise<void> => {
  const response = await sidecarFetch(`${BASE}/api/yunbao/memory/star`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ run_id: runId, starred }),
  });
  const result = await response.json();
  if (!response.ok || result.ok !== true || result.run_id !== runId || result.starred !== starred) {
    throw new Error(result.detail?.message ?? '未收到对应对话的确认，请刷新后重试。');
  }
};

/** 今日早报（#46）：桌宠采集 + 工作台话题 → LLM 温暖回顾（一天一份，蒸馏落 daily_journal）。 */
export interface YunbaoBriefing {
  date: string;
  summary: string;
  cached: boolean;
  generated_at: number;
}

export const fetchBriefing = (force = false) =>
  getJson<{ briefing: YunbaoBriefing }>(`/api/yunbao/briefing?force=${force}`);

/** 这阵子的回顾（#46）：只读 daily_journal 蒸馏层 → LLM 阶段总结。 */
export const fetchReview = (days = 7) => getJson<{ review: string }>(`/api/yunbao/review?days=${days}`);

/** #42 欢迎语个性化（记忆展示窗，模板版）：最近对话（可一键 @接续）+ 画像「最近在忙」。 */
export const fetchWelcome = () =>
  getJson<{
    recent: { run_id: string; title: string; preview: string } | null;
    focus: string | null;
  }>(`/api/yunbao/welcome`);

/** 生成网页（#52）：发起异步任务 + 轮询直到完成。
 *  不用长挂请求——WKWebView fetch 60s 上限会把长内容生成掐成「Load failed」。 */
export function artifactJobDeadlineMs(
  startedAtMs: number,
  backendTimeoutSec: number,
): number {
  const timeoutSec = Number.isFinite(backendTimeoutSec) && backendTimeoutSec > 0
    ? backendTimeoutSec
    : 540;
  return startedAtMs + (timeoutSec * 1000) + 60_000;
}

export async function pollArtifactJob(
  jobId: string,
  backendTimeoutSec: number,
  onProgress?: (chars: number) => void,
): Promise<YunbaoArtifact> {
  const deadline = artifactJobDeadlineMs(Date.now(), backendTimeoutSec);
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    if (Date.now() > deadline) throw new Error('生成超时，请稍后重试');
    const res = await sidecarFetch(`${BASE}/api/yunbao/artifact/job?id=${jobId}`);
    if (!res.ok) throw new Error(`生成状态查询失败 (${res.status})`);
    const job = (await res.json()) as {
      status: string;
      artifact?: YunbaoArtifact;
      message?: string;
      chars?: number;
    };
    if (job.status === 'done' && job.artifact) return job.artifact;
    if (job.status === 'error') throw new Error(job.message ?? '生成失败');
    if (typeof job.chars === 'number') onProgress?.(job.chars);
  }
}

export async function generateArtifact(
  markdown: string,
  title = '',
  style = 'elegant-light',
  mode = 'chat',
  onProgress?: (chars: number) => void,
): Promise<YunbaoArtifact> {
  const startRes = await sidecarFetch(`${BASE}/api/yunbao/artifact/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ markdown, title, mode, style }),
  });
  if (!startRes.ok) {
    const body = (await startRes.json().catch(() => ({}))) as { detail?: { message?: string } };
    throw new Error(body.detail?.message ?? `生成失败 (${startRes.status})`);
  }
  const {
    job_id: jobId,
    timeout_sec: backendTimeoutSec,
  } = (await startRes.json()) as {
    job_id: string;
    timeout_sec: number;
  };

  return pollArtifactJob(jobId, backendTimeoutSec, onProgress);
}

export async function reviseArtifact(
  path: string,
  feedback: string,
  onProgress?: (chars: number) => void,
): Promise<YunbaoArtifact> {
  const response = await sidecarFetch(`${BASE}/api/yunbao/artifact/revise`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, feedback }),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as {
      detail?: { message?: string };
    };
    throw new Error(body.detail?.message ?? `修改失败 (${response.status})`);
  }
  const {
    job_id: jobId,
    timeout_sec: backendTimeoutSec,
  } = (await response.json()) as {
    job_id: string;
    timeout_sec: number;
  };
  return pollArtifactJob(jobId, backendTimeoutSec, onProgress);
}

export async function deleteMuseumItem(item: MuseumItemSelector): Promise<boolean> {
  const response = await sidecarFetch(`${BASE}/api/yunbao/museum/delete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(museumSelector(item)),
  });
  if (!response.ok) return false;
  const data = (await response.json()) as { deleted: boolean };
  return data.deleted;
}

export const exportMuseumItem = (item: MuseumItemSelector): Promise<boolean> =>
  postOk('/api/yunbao/museum/export', museumSelector(item));

export async function probeMuseumPreview(url: string): Promise<boolean> {
  const response = await sidecarFetch(url).catch(() => null);
  return Boolean(response?.ok);
}

/** img/iframe 用：带 token 查询参数的媒体 URL（无法带 Authorization 头）。 */
export const yunbaoMediaUrl = (path: string) =>
  sidecarAuthedHttpUrl(`/api/yunbao/media?path=${encodeURIComponent(path)}`);

/** 写 AK/SK 到 ~/.ctyun/config（与桌宠/cli-kyzs 同源）。 */
export async function saveCtyunCredentials(accessKey: string, secretKey: string): Promise<boolean> {
  const response = await sidecarFetch(`${BASE}/api/yunbao/ctyun-credentials`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ access_key: accessKey, secret_key: secretKey }),
  });
  if (!response.ok) return false;
  const data = (await response.json()) as { saved: boolean };
  return data.saved;
}

/** 内嵌桌宠设置（defaults 域），保存默认重启桌宠生效。 */
export type PetSettings = Record<string, string | number | boolean | null>;

export const fetchPetSettings = () => getJson<{
  available?: boolean;
  settings: PetSettings;
  sound_defaults: Record<string, string>;
}>('/api/yunbao/pet-settings');

export async function savePetSettings(settings: PetSettings, restartPet = true): Promise<PetSettings> {
  const response = await sidecarFetch(`${BASE}/api/yunbao/pet-settings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ settings, restart_pet: restartPet }),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { detail?: { message?: string } };
    throw new Error(body.detail?.message ?? `pet settings save failed (${response.status})`);
  }
  const data = (await response.json()) as { applied: PetSettings };
  if (Object.entries(settings).some(([key, value]) => value != null && data.applied[key] !== value)) {
    throw new Error('部分桌宠设置未保存，请核对后重试。');
  }
  return data.applied;
}
