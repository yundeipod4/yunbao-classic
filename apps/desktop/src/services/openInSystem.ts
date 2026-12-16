/** Open rendered workspace deliverables with the operating system. */

import { invoke, isTauri } from '@tauri-apps/api/core';

import { isBinaryWorkspacePath } from './workspacePathLinks';

export function isHtmlWorkspacePath(value: string): boolean {
  return /\.html?$/i.test(value.trim());
}

const NATIVE_DELIVERABLE_EXTENSIONS = new Set([
  'doc',
  'docx',
  'pdf',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'pages',
  'numbers',
  'key',
  'zip',
]);

export function shouldOpenWorkspacePathInSystem(value: string): boolean {
  if (isHtmlWorkspacePath(value)) return true;
  if (isBinaryWorkspacePath(value)) return true;
  const extension = value.trim().split('.').pop()?.toLowerCase() ?? '';
  return NATIVE_DELIVERABLE_EXTENSIONS.has(extension);
}

export function absoluteWorkspacePath(
  workspaceRoot: string | undefined | null,
  relativePath: string,
): string | null {
  const root = (workspaceRoot ?? '').trim();
  const original = relativePath.trim();
  if (!original) return null;
  if (!root) return null;
  if (/[\u0000-\u001f\u007f]/.test(root) || /[\u0000-\u001f\u007f]/.test(original)) return null;
  if (/[\\/]$/.test(original)) return null;
  const separator = root.includes('\\') && !root.includes('/') ? '\\' : '/';
  const base = root.replace(/[\\/]+/g, separator).replace(/[\\/]+$/, '');
  const clean = original.replace(/[\\/]+/g, separator);
  if (clean.split(separator).includes('..')) return null;
  if (/^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(original)) {
    const candidate = clean.replace(/[\\/]+$/, '');
    const comparableBase = separator === '\\' ? base.toLowerCase() : base;
    const comparableCandidate = separator === '\\' ? candidate.toLowerCase() : candidate;
    if (
      comparableCandidate !== comparableBase
      && !comparableCandidate.startsWith(`${comparableBase}${separator}`)
    ) {
      return null;
    }
    return candidate;
  }
  return `${base}${separator}${clean}`;
}

export function normalizeSystemPathError(error: unknown): Error {
  if (error instanceof Error) return error;
  if (typeof error === 'string' && error.trim()) return new Error(error.trim());
  if (error && typeof error === 'object' && 'message' in error) {
    const message = String(error.message).trim();
    if (message) return new Error(message);
  }
  return new Error(String(error || 'System path command failed'));
}

export async function openPathInSystem(absolutePath: string): Promise<void> {
  const path = absolutePath.trim();
  if (!path) throw new Error('empty path');

  if (!isTauri()) {
    throw new Error('System file opening requires the desktop app');
  }
  try {
    await invoke('clutch_open_path', { path });
  } catch (error) {
    throw normalizeSystemPathError(error);
  }
}

export async function revealPathInSystem(absolutePath: string): Promise<void> {
  const path = absolutePath.trim();
  if (!path) throw new Error('empty path');

  if (!isTauri()) {
    throw new Error('System file revealing requires the desktop app');
  }
  try {
    await invoke('clutch_reveal_path', { path });
  } catch (error) {
    throw normalizeSystemPathError(error);
  }
}
