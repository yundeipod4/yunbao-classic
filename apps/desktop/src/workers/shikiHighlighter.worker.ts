import type {
  ShikiHighlightRequest,
  ShikiHighlightResponse,
} from '../services/shikiHighlighter';
import { highlightWithShiki } from './shikiHighlighterEngine';

self.addEventListener('message', async (event: MessageEvent<ShikiHighlightRequest>) => {
  const request = event.data;
  if (request?.type !== 'highlight') return;
  const response: ShikiHighlightResponse = {
    id: request.id,
    type: 'highlight-result',
    result: null,
  };
  try {
    response.result = await highlightWithShiki(request);
  } catch (error) {
    // Never post source text, paths or an exception message containing code.
    response.failure = { errorType: error instanceof Error ? error.name.slice(0, 80) : 'UnknownError' };
  }
  self.postMessage(response);
});
