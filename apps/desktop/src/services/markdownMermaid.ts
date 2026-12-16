let renderTail: Promise<unknown> = Promise.resolve();

/** Mermaid has mutable global theme/config. Keep initialize + render together;
 * this only serializes the library, not task execution or transcript state. */
export function renderMermaid(id: string, source: string, dark: boolean, signal: AbortSignal): Promise<string> {
  const job = renderTail.then(async () => {
    signal.throwIfAborted();
    const { default: mermaid } = await import('mermaid');
    signal.throwIfAborted();
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', htmlLabels: false,
      theme: dark ? 'dark' : 'default', flowchart: { htmlLabels: false },
      // Match native 2.1.1's actor-only override. themeVariables.actorBkg also
      // changes text/lifelines; scoped themeCSS leaves those theme roles intact.
      themeCSS: 'rect.actor { fill: #fff8e6; stroke: #ffcc4b; } text.actor, text.actor tspan { fill: #2e2f33; }',
    });
    const host = document.createElement('div');
    host.setAttribute('aria-hidden', 'true');
    host.inert = true;
    host.style.cssText = 'position:fixed;inset:0 auto auto 0;visibility:hidden;pointer-events:none;';
    document.body.append(host);
    try {
      const result = await mermaid.render(id, source, host);
      signal.throwIfAborted();
      return result.svg;
    } finally { host.remove(); }
  });
  // Rejection is returned to the caller; it must not poison later diagrams.
  renderTail = job.catch(() => undefined);
  return job;
}
