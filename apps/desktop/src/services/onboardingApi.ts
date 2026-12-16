import { sidecarFetch, sidecarHttpUrl } from './sidecarUrl';

export async function completeOnboarding(): Promise<void> {
  const response = await sidecarFetch(sidecarHttpUrl('/api/preferences/onboarding-complete'), {
    method: 'POST',
  });
  if (!response.ok) {
    throw new Error(`onboarding complete failed (${response.status})`);
  }
}

export async function pollHealth(signal?: AbortSignal): Promise<{ ok: boolean; message?: string }> {
  let response: Response;
  try {
    response = await sidecarFetch(sidecarHttpUrl('/health'), { signal });
  } catch (error: unknown) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
  if (!response.ok) {
    return { ok: false, message: `HTTP ${response.status}` };
  }
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    return { ok: false, message: 'Invalid health response' };
  }
  try {
    const body = (await response.json()) as { status?: string };
    if (body.status === 'ok') {
      return { ok: true };
    }
    return { ok: false, message: `Unexpected status: ${body.status ?? 'missing'}` };
  } catch {
    return { ok: false, message: 'Invalid health response' };
  }
}
