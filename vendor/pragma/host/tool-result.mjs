/** Yunbao's text-only Python port -> the selected SDK's native tool result.
 * The legacy branch supports explicit previous-bundle regression (5232703);
 * it must not interpret or replace results produced by native SDK tools. */
export function hostTextResult(sdk, { text, ...options }) {
  return sdk.core.createTextToolResult
    ? sdk.core.createTextToolResult(text, options)
    : { text, ...options };
}
