import type { ToolStep, ToolStepKind, ToolStepStatus } from '../types';
import {
  toolFocusForStep,
  toolKindForStep,
  toolLeafName,
  toolNameForStep,
} from './toolSemantics';

export { parseToolStepDetail, toolFocusForStep as stepFocusLine } from './toolSemantics';
export type { ParsedToolDetail } from './toolSemantics';

export const TOOL_TRAIL_PEEK = 4;
export const TOOL_TRAIL_PEEK_LIVE = 6;

type LegacyToolStep = Partial<ToolStep> & {
  name?: unknown;
  step_index?: unknown;
};

function cleanString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}


function safeStatus(value: unknown): ToolStepStatus {
  if (['running', 'completed', 'failed', 'awaiting', 'cancelled'].includes(String(value))) {
    return value as ToolStepStatus;
  }
  return 'running';
}

function basename(value: string): string {
  const normalized = value.replace(/\\/g, '/').replace(/\/$/, '');
  return normalized.split('/').pop() || value;
}

function host(value: string): string {
  try {
    return new URL(value).hostname.replace(/^www\./, '') || value;
  } catch {
    return value;
  }
}

function isGenericTitle(title: string, tool: string): boolean {
  if (!title) return true;
  const normalizedTitle = title.toLowerCase().replace(/[\s-]+/g, '_');
  const normalizedTool = toolLeafName(tool).toLowerCase().replace(/[\s-]+/g, '_');
  return normalizedTitle === normalizedTool
    || normalizedTitle === tool.toLowerCase().replace(/[\s-]+/g, '_')
    || /^(?:web_?fetch|update_?\d*_?todos?|tool|工具操作)$/.test(normalizedTitle);
}

function humanTitle(kind: ToolStepKind, status: ToolStepStatus, focus: string | null): string {
  if (kind === 'other') {
    if (status === 'awaiting') return '等待确认工具操作';
    if (status === 'failed') return '工具操作失败';
    if (status === 'completed') return '已完成工具操作';
    return '正在执行工具操作';
  }

  const target = focus
    ? kind === 'fetch'
      ? host(focus)
      : ['read', 'edit'].includes(kind)
        ? basename(focus)
        : focus
    : '';
  const verb: Record<ToolStepKind, string> = {
    read: '读取',
    fetch: '访问',
    search: '搜索',
    list: '查看',
    edit: '修改',
    execute: '运行',
    other: '执行',
  };
  return `${verb[kind]}${target ? ` ${target}` : ''}`;
}

export function normalizeToolStepForDisplay(input: ToolStep): ToolStep {
  const legacy = input as LegacyToolStep;
  const tool = toolNameForStep(legacy);
  const status = safeStatus(legacy.status);
  const kind = toolKindForStep(legacy);
  const focus = toolFocusForStep(legacy);
  const rawTitle = cleanString(legacy.title);
  const stepIndex = Number.isFinite(Number(legacy.stepIndex ?? legacy.step_index))
    ? Number(legacy.stepIndex ?? legacy.step_index)
    : undefined;

  return {
    ...input,
    id: cleanString(legacy.id) || `tool-${stepIndex ?? 0}-${toolLeafName(tool)}`,
    tool,
    kind,
    status,
    title: isGenericTitle(rawTitle, tool) ? humanTitle(kind, status, focus) : rawTitle,
    stepIndex,
  };
}

export function normalizeToolStepsForDisplay(
  steps: ToolStep[] | null | undefined,
): ToolStep[] {
  const normalized = (steps ?? []).map(normalizeToolStepForDisplay);

  const ordered: ToolStep[] = [];
  const positions = new Map<string, number>();
  for (const item of normalized) {
    const existing = positions.get(item.id);
    if (existing === undefined) {
      positions.set(item.id, ordered.length);
      ordered.push(item);
    } else {
      ordered[existing] = item;
    }
  }
  return ordered;
}

export function resolveLiveActivitySteps(
  pending: ToolStep[] | null | undefined,
): ToolStep[] {
  return pending ?? [];
}

/** Prefer index.html when opening a newly generated browsable page. */
export function pickPrimaryHtmlPath(paths: string[]): string | null {
  const html = paths.filter((value) => /\.html?$/i.test(value.trim()));
  if (!html.length) return null;
  const index = html.find((value) => /(?:^|[/\\])index\.html?$/i.test(value));
  return index ?? html.at(-1) ?? null;
}

export type DeliverableKind = 'html' | 'image' | 'video' | 'code' | 'answer' | 'mixed';
export type DeliverableGoal =
  | 'search'
  | 'summarize'
  | 'visualize'
  | 'present'
  | 'implement'
  | 'ask';

/** Keep the browser-opening decision aligned with backend deliverable_intent.py. */
const GOAL_PATTERNS: Record<DeliverableGoal, RegExp> = {
  search:
    /搜索|搜一下|查一下|查下|查找|检索|look\s*up|search\s+(for|the)|关于.+的介绍|资料|相关信息/i,
  summarize:
    /总结|概括|归纳|简介|介绍一下|講講|讲讲|summarize|summary|概述|梳理一下/i,
  visualize:
    /生成图片|画[一张張]|画个|画一|出图|配图|配一张|海报|插画|封面|示意图|视觉|好看的图|一张图|圖像|图像|图片|写真|信息图|資訊圖|可视化|視覺化|图表|圖表|infographic|短视频|短片|视频|片头|动画|动图|\b(image|picture|photo|poster|illustration|cover|video|clip|animation|infographic|chart|diagram)\b|(generate|create|make|draw)\s+(an?\s+)?(image|picture|photo|poster|video|infographic)/i,
  present:
    /\bhtml\b|\.html?\b|网页|落地页|站点页|单页|首页|展示页|介绍页|介绍站|展示站|打开看|能打开|可浏览|做成页|做成一个页|做个页|页面展示|登录页|注册页|登錄頁|註冊頁|登录|登錄|注册|註冊|\b(login|signup|sign[-_ ]?up|sign[-_ ]?in|auth)\b|\b(web\s*page|webpage|landing\s*page|static\s*site|single[- ]page)\b/i,
  implement:
    /写[一段]?代码|写个脚本|实现|函数|pytest|单元测试|\b(python|typescript|javascript|rust|go)\b|\b(code|script|function|implement|refactor)\b|跑一下测试|写测试/i,
  ask:
    /^(什么|什麼|谁|誰|为什么|為什麼|怎么|怎麼|哪|是否|是不是|怎么样|怎麼樣)\b|\b(what|who|why|how|which|is)\b|[?？]\s*$/i,
};

const VIDEO_DELIVERABLE_RE = /短视频|短片|视频|片头|动画|\b(video|clip|animation|mp4)\b/i;

export function decomposeUserGoals(
  userText: string | null | undefined,
): Set<DeliverableGoal> {
  const text = (userText ?? '').trim();
  const goals = new Set<DeliverableGoal>();
  if (!text) return goals;
  (Object.keys(GOAL_PATTERNS) as DeliverableGoal[]).forEach((goal) => {
    if (GOAL_PATTERNS[goal].test(text)) goals.add(goal);
  });
  if (/(做|写|生成).{0,8}介绍/.test(text) && !goals.has('present') && !goals.has('visualize')) {
    goals.add('summarize');
  }
  if (!goals.size) goals.add(text.length < 40 ? 'ask' : 'summarize');
  return goals;
}

export function classifyDeliverableIntent(
  userText: string | null | undefined,
): DeliverableKind {
  const goals = decomposeUserGoals(userText);
  const text = (userText ?? '').trim();
  const wantsPresent = goals.has('present');
  const wantsVisual = goals.has('visualize');
  const wantsVideo = wantsVisual && VIDEO_DELIVERABLE_RE.test(text);
  const wantsCode = goals.has('implement') && !wantsPresent && !wantsVisual;
  if (wantsPresent && wantsVisual) return 'mixed';
  if (wantsPresent) return 'html';
  if (wantsVideo) return 'video';
  if (wantsVisual) return 'image';
  if (wantsCode) return 'code';
  return 'answer';
}

export function wantsBrowserPreview(userText: string | null | undefined): boolean {
  const kind = classifyDeliverableIntent(userText);
  return kind === 'html' || kind === 'mixed';
}

type ActivityLocale = 'zh' | 'en';

export function verbGroupHeaderLabel(
  steps: ToolStep[],
  locale: ActivityLocale = 'zh',
): string {
  const normalized = normalizeToolStepsForDisplay(steps);
  if (!normalized.length) return '';
  const counts = new Map<ToolStepKind, number>();
  for (const item of normalized) counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
  const hasRunning = normalized.some((item) => item.status === 'running');
  const runningKinds = new Set(normalized.filter((item) => item.status === 'running').map((item) => item.kind));
  const orderCandidates: ToolStepKind[] = [
    ...Array.from(runningKinds),
    'read', 'fetch', 'search', 'list', 'edit', 'execute', 'other',
  ];
  const order = orderCandidates.filter((kind, index, all) => all.indexOf(kind) === index);

  const labels = order.flatMap((kind) => {
    const count = counts.get(kind) ?? 0;
    if (!count) return [];
    const active = hasRunning && runningKinds.has(kind);
    if (locale === 'zh') {
      const completed: Record<ToolStepKind, string> = {
        read: `已读取 ${count} 个文件`,
        fetch: `已访问 ${count} 个页面`,
        search: `已搜索 ${count} 项`,
        list: `已查看 ${count} 个目录`,
        edit: `已修改 ${count} 个文件`,
        execute: `已运行 ${count} 条命令`,
        other: `已完成 ${count} 项操作`,
      };
      const running: Record<ToolStepKind, string> = {
        read: `正在读取 ${count} 个文件`,
        fetch: `正在访问 ${count} 个页面`,
        search: `正在搜索 ${count} 项`,
        list: `正在查看 ${count} 个目录`,
        edit: `正在修改 ${count} 个文件`,
        execute: `正在运行 ${count} 条命令`,
        other: `正在执行 ${count} 项操作`,
      };
      return [active ? running[kind] : completed[kind]];
    }
    const completed: Record<ToolStepKind, string> = {
      read: `Read ${count} ${count === 1 ? 'file' : 'files'}`,
      fetch: `Fetched ${count} ${count === 1 ? 'page' : 'pages'}`,
      search: `Searched ${count} ${count === 1 ? 'query' : 'queries'}`,
      list: `Listed ${count} ${count === 1 ? 'dir' : 'dirs'}`,
      edit: `Edited ${count} ${count === 1 ? 'file' : 'files'}`,
      execute: `Ran ${count} ${count === 1 ? 'command' : 'commands'}`,
      other: `Completed ${count} ${count === 1 ? 'operation' : 'operations'}`,
    };
    const running: Record<ToolStepKind, string> = {
      read: `Reading ${count} ${count === 1 ? 'file' : 'files'}`,
      fetch: `Fetching ${count} ${count === 1 ? 'page' : 'pages'}`,
      search: `Searching ${count} ${count === 1 ? 'query' : 'queries'}`,
      list: `Listing ${count} ${count === 1 ? 'dir' : 'dirs'}`,
      edit: `Editing ${count} ${count === 1 ? 'file' : 'files'}`,
      execute: `Running ${count} ${count === 1 ? 'command' : 'commands'}`,
      other: `Running ${count} ${count === 1 ? 'operation' : 'operations'}`,
    };
    return [active ? running[kind] : completed[kind]];
  });
  return labels.join(locale === 'zh' ? ' · ' : ', ');
}
