/**
 * Apply a picker choice to the current Composer draft.
 *
 * A typed `/…` or `#…` trigger owns only the suffix that opened its picker.
 * A picker opened from the `+` menu has no trigger range and therefore appends
 * without interpreting older slashes or hashes in the user's draft.
 */
export function applyComposerPickerSelection(
  value: string,
  triggerStart: number | null,
  trigger: '/' | '#',
  replacement: string,
): string {
  if (
    triggerStart !== null
    && triggerStart >= 0
    && triggerStart < value.length
    && value[triggerStart] === trigger
  ) {
    return `${value.slice(0, triggerStart)}${replacement} `;
  }
  const separator = value.length > 0 && !/\s$/u.test(value) ? ' ' : '';
  return `${value}${separator}${replacement} `;
}

/** Remove only the active typed resource suffix after attaching a resource. */
export function removeComposerPickerTrigger(
  value: string,
  triggerStart: number | null,
  trigger: '/' | '#' | '@',
): string {
  if (
    triggerStart === null
    || triggerStart < 0
    || triggerStart >= value.length
    || value[triggerStart] !== trigger
  ) return value;
  const prefix = value.slice(0, triggerStart).trimEnd();
  return prefix ? `${prefix} ` : '';
}

/** Explicit picker commands from the editable input, never serialized materials. */
export function collectComposerSkillInvocations(input: string): string[] {
  const keys = new Set<string>();
  let fence = '';
  for (const line of input.split('\n')) {
    const delimiter = line.match(/^\s{0,3}(`{3,}|~{3,})/u)?.[1];
    if (delimiter) {
      if (!fence) fence = delimiter;
      else if (delimiter[0] === fence[0] && delimiter.length >= fence.length) fence = '';
      continue;
    }
    if (fence || /^\s*>/u.test(line) || /^(?: {4}|\t)/u.test(line)) continue;
    const commands = line.replace(
      /`+[^`]*`+|"[^"]*"|'[^']*'|“[^”]*”|「[^」]*」|『[^』]*』/gu,
      ' ',
    );
    // Chinese prose does not require a space after sentence punctuation.
    // Keep slash/dot out of the leading boundary so paths and URLs stay inert.
    for (const match of commands.matchAll(/(?:^|[\s，。；！？：、])\/skill:([^\s`"'“”‘’「」『』<>()[\]{},，。;；!?！？：、]+)/gu)) {
      keys.add(match[1]);
    }
  }
  return [...keys];
}
