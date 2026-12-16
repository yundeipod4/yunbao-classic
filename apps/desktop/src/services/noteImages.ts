import { SIDECAR_BASE, sidecarFetch } from './sidecarUrl';

export type NoteImageInput = File | { path: string };
export const NOTE_IMAGE_ACCEPT = 'image/png,image/jpeg,image/gif,image/webp';
// Unsupported image types still belong to the note action: show an error,
// never silently reroute a Finder image to the AI companion.
export const isNoteImagePath = (path: string) => /\.(?:png|jpe?g|gif|webp|svg|avif|hei[cf]|bmp|tiff?|ico)$/iu.test(path);
export const isNoteImageFile = (file: File) => file.type.startsWith('image/') || isNoteImagePath(file.name);
export interface NoteImageImportResult {
  images: string[];
  failures: string[];
}

export async function importNoteImages(note: string, files: NoteImageInput[]): Promise<NoteImageImportResult> {
  // Read actual File objects before awaiting; never retain transient clipboard items.
  const results: string[] = [];
  const failures: string[] = [];
  for (const file of files) {
    const name = 'path' in file ? file.path.split(/[\\/]/u).at(-1)! : file.name;
    try {
      let body: { note: string; source_path?: string; data_base64?: string };
      if ('path' in file) body = { note, source_path: file.path };
      else {
        if (file.size > 10 * 1024 * 1024) throw new Error('单张图片不能超过 10 MB');
        const data = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(',')[1]);
          reader.onerror = () => reject(new Error(`无法读取 ${name}`));
          reader.onabort = () => reject(new Error('图片读取已取消'));
          reader.readAsDataURL(file);
        });
        body = { note, data_base64: data };
      }
      const response = await sidecarFetch(`${SIDECAR_BASE}/api/workspace/note/image`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      if (!response.ok) {
        const error = await response.json() as { detail?: { message?: string } };
        throw new Error(error.detail?.message ?? `图片保存失败 (${response.status})`);
      }
      const result = await response.json() as { src: string };
      const alt = name.replace(/\.[^.]+$/u, '').replace(/[\\[\]\r\n]/gu, ' ').trim() || '图片';
      results.push(`![${alt}](${result.src})`);
    } catch (error) {
      // Each attachment has an independent API receipt. Preserve successful
      // imports and report the failed filenames rather than losing the batch.
      failures.push(`${name}：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { images: results, failures };
}

export async function noteImageUrl(note: string, src: string): Promise<string> {
  if (/^https?:\/\//iu.test(src) || /^data:image\/(?:png|jpeg|gif|webp);base64,/iu.test(src)) {
    return src;
  }
  // Native img-src excludes the sidecar origin. Read through the existing
  // authenticated connect-src path; only the bounded image bytes reach the DOM.
  // A data URL shares the editor/preview/dialog lifecycle without blob leases.
  const response = await sidecarFetch(`${SIDECAR_BASE}/api/workspace/note/image?note=${encodeURIComponent(note)}&src=${encodeURIComponent(src)}`);
  if (!response.ok) throw new Error(`图片读取失败 (${response.status})`);
  const blob = await response.blob();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('图片读取失败'));
    reader.onabort = () => reject(new Error('图片读取已取消'));
    reader.readAsDataURL(blob);
  });
}
