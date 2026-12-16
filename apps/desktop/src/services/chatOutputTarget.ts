import type { ToolStep } from '../types';
import { recordFromJson, toolArgumentsForStep } from './toolSemantics';

/** Native inline and independently retained receipts already have an owner. */
export function isToolOutputOpenable(step: ToolStep): boolean {
  return Boolean(step.tool?.trim()) && step.result?.storage !== 'inline'
    && !step.result?.turnId && step.result?.status !== 'withheld';
}

export type ToolLogResolver = (step: ToolStep) => (() => void) | undefined;

// mcp_react emits a one-based number and at most 240 characters of JSON.
// Truncated arguments cannot prove a match. Neither can a repeated call in
// another turn: these legacy lines do not carry the original tool-call id.
const auditLine = /^(?:\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} CST\] )?\[(?:CHAT|MCP)\] Step (\d+): (\S+) args=(\{.*\})$/u;

export function createToolLogResolver(
  logs: readonly string[], open: (index: number) => void,
): ToolLogResolver | undefined {
  const targets = new Map<string, number | null>();
  const indexCall = (alias: string, args: Record<string, unknown>, number: number | undefined, index: number) => {
    const key = JSON.stringify([alias, args, number]);
    targets.set(key, targets.has(key) ? null : index);
  };
  logs.forEach((line, index) => {
    const match = auditLine.exec(line);
    if (!match) return;
    const args = recordFromJson(match[3]);
    if (!args) return;
    const alias = match[2];
    // The historic ToolStep stores either the full alias or short_tool_name.
    for (const name of new Set([alias, alias.replace(/^.*?__/u, '')])) {
      indexCall(name, args, Number(match[1]) - 1, index);
      indexCall(name, args, undefined, index);
    }
  });
  if (!targets.size) return;
  return step => {
    if (!isToolOutputOpenable(step)) return;
    const index = targets.get(JSON.stringify([step.tool, toolArgumentsForStep(step), step.stepIndex]));
    return index == null ? undefined : () => open(index);
  };
}
