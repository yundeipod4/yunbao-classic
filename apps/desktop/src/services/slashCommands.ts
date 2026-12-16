/** Built-in chat commands; `/skill:…` remains a separate capability. */

export type SlashCommandId = 'plan' | 'compact' | 'todos' | 'help';

export interface SlashCommand {
  id: SlashCommandId;
  token: string;
  label: string;
  description: string;
}

export const SLASH_COMMANDS: SlashCommand[] = [
  {
    id: 'plan',
    token: 'plan',
    label: '/plan',
    description: '进入只读规划模式，切回 Agent 后才执行修改',
  },
  {
    id: 'compact',
    token: 'compact',
    label: '/compact',
    description: '压缩当前对话上下文并保留进度摘要',
  },
  {
    id: 'todos',
    token: 'todos',
    label: '/todos',
    description: '定位当前 Todo 清单',
  },
  {
    id: 'help',
    token: 'help',
    label: '/help',
    description: '查看可用命令',
  },
];

export function filterSlashCommands(filter: string): SlashCommand[] {
  const query = filter.trim().toLowerCase();
  if (!query) return SLASH_COMMANDS;
  return SLASH_COMMANDS.filter(
    (command) => command.token.startsWith(query)
      || command.label.toLowerCase().includes(query),
  );
}

export function matchExactSlashCommand(text: string): SlashCommand | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) return null;
  const token = trimmed.slice(1).toLowerCase();
  if (!token || token.includes(' ') || token.startsWith('skill:')) return null;
  return SLASH_COMMANDS.find((command) => command.token === token) ?? null;
}
