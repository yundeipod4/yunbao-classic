import {
  isSidecarApiPath,
  sidecarAuthedHttpUrl,
  sidecarFetch,
  sidecarHttpUrl,
  workspaceMediaUrl,
} from './sidecarUrl';

export const IMAGE_MARKER_RE = /\[image:\s*(data:image\/[^\]]+)\]\s*/gi;
export const VIDEO_MARKER_RE = /\[video:\s*((?:https?:\/\/|\/api\/)[^\]]+)\]\s*/gi;

export interface ParsedChatContent {
  text: string;
  images: Array<{ src: string; alt: string }>;
  videos: Array<{ src: string; title: string }>;
  hasBinaryPayload?: boolean;
  binaryHint?: string;
}

export async function resolveChatVideoPlaybackSrc(src: string): Promise<string> {
  const trimmed = src.trim();
  return isSidecarApiPath(trimmed) ? sidecarAuthedHttpUrl(trimmed) : trimmed;
}

export async function fetchChatVideoBlob(src: string): Promise<Blob> {
  const trimmed = src.trim();
  let fetchUrl = trimmed;
  if (isSidecarApiPath(trimmed)) {
    if (trimmed.startsWith('/api/')) {
      fetchUrl = sidecarHttpUrl(trimmed);
    } else {
      const url = new URL(trimmed);
      fetchUrl = sidecarHttpUrl(`${url.pathname}${url.search}`);
    }
  }
  const response = isSidecarApiPath(trimmed)
    ? await sidecarFetch(fetchUrl)
    : await fetch(fetchUrl);
  if (!response.ok) {
    throw new Error(`Download failed (${response.status})`);
  }
  return response.blob();
}

export function immediateChatMediaSource(url?: string | null): string | null {
  const trimmed = url?.trim();
  if (!trimmed || isSidecarApiPath(trimmed)) return null;
  return trimmed;
}

export function resolveChatMediaSource(
  path?: string | null,
  url?: string | null,
  runId = '',
): Promise<string> | null {
  if (path?.trim()) return workspaceMediaUrl(path.trim(), runId);
  if (url?.trim()) return sidecarAuthedHttpUrl(url.trim());
  return null;
}

export const BINARY_PLACEHOLDER = '[该回复包含附件二进制内容，已自动移除乱码，建议查看附件或手动确认文件类型]';

function looksLikeBinaryPayload(text: string): boolean {
  if (!text) return false;
  const sample = text.slice(0, 4096);
  if (text.includes('PK\u0003\u0004')) return true;
  if (/(?:^|[\r\n])%PDF-\d\.\d(?:\r?\n|\r|\\n)(?:%[^\x00-\x7f]|\s*\d+\s+\d+\s+obj\b)/u.test(text)) return true;
  if (text.includes('\u0000')) return true;

  if (!sample) return false;
  let suspicious = 0;
  let replacementChars = 0;

  for (const char of sample) {
    if (char === '\uFFFD') {
      replacementChars += 1;
    }
  }
  if (replacementChars >= 6 && replacementChars > sample.length * 0.05) return true;

  if (/[^\x09\x0A\x0D\x20-\x7E]/.test(sample)) {
    let highBit = 0;
    for (const char of sample) {
      const code = char.charCodeAt(0);
      // Formatting whitespace is valid text, including in short CJK paragraphs.
      // Counting it as binary can replace an entire growing answer mid-stream.
      if (code === 9 || code === 10 || code === 13) continue;
      if (
        code < 0x20
        || (code >= 0x7f && code <= 0xff)
      ) {
        highBit += 1;
      }
    }
    if (highBit > Math.max(16, Math.floor(sample.length * 0.2))) {
      return true;
    }
  }

  for (const char of sample) {
    const code = char.charCodeAt(0);
    if (code === 9 || code === 10 || code === 13) continue;
    const printable =
      (code >= 0x20 && code <= 0x7e)
      || (code >= 0xa0)
      || (code === 0x2026)
      || (code >= 0x2000 && code <= 0x2bff)
      || (code >= 0x4e00 && code <= 0x9fff);
    if (!printable) suspicious += 1;
  }

  return suspicious > Math.max(16, Math.floor(sample.length * 0.15));
}

export function parseChatTextForDisplay(text: string): {
  text: string;
  hasBinaryPayload: boolean;
  binaryHint?: string;
} {
  if (!looksLikeBinaryPayload(text)) {
    return { text, hasBinaryPayload: false };
  }
  return {
    text: BINARY_PLACEHOLDER,
    hasBinaryPayload: true,
    binaryHint: '检测到附件二进制内容，请通过附件预览查看。',
  };
}

function parseMessageImages(text: string): { text: string; images: string[] } {
  const images: string[] = [];
  const stripped = text.replace(IMAGE_MARKER_RE, (_, url: string) => {
    images.push(url.trim());
    return '';
  }).trim();
  return { text: stripped, images };
}

function parseMessageVideos(text: string): {
  text: string;
  videos: Array<{ src: string; title: string }>;
} {
  const videos: Array<{ src: string; title: string }> = [];
  const stripped = text.replace(VIDEO_MARKER_RE, (_, url: string) => {
    videos.push({ src: url.trim(), title: 'Generated video' });
    return '';
  }).trim();
  return { text: stripped, videos };
}

export function parseChatContent(text: string): ParsedChatContent {
  const sanitized = parseChatTextForDisplay(text);
  if (sanitized.hasBinaryPayload) {
    return {
      text: sanitized.text,
      images: [],
      videos: [],
      hasBinaryPayload: true,
      binaryHint: sanitized.binaryHint,
    };
  }

  const fromVideos = parseMessageVideos(text);
  const fromMarkers = parseMessageImages(fromVideos.text);
  return {
    // Markdown images stay in text so the single G2 Markdown renderer owns
    // source order, natural dimensions, loading and failure presentation.
    text: fromMarkers.text,
    images: fromMarkers.images.map(src => ({ src, alt: 'Attached screenshot' })),
    videos: fromVideos.videos,
  };
}
