/** Object URL registry: every package byte buffer becomes a revocable blob URL. */

const created = new Set<string>();

export function blobUrl(bytes: Uint8Array, mime: string): string {
  const url = URL.createObjectURL(new Blob([bytes as unknown as BlobPart], { type: mime }));
  created.add(url);
  return url;
}

/**
 * Revoke exactly the given URLs.
 * Callers must revoke only the URLs they created: revoking everything while a newer
 * batch is already live would blank the images that are currently on screen.
 */
export function revokeUrls(urls: Iterable<string>): void {
  for (const url of urls) {
    URL.revokeObjectURL(url);
    created.delete(url);
  }
}

export function revokeAll(): void {
  for (const url of created) URL.revokeObjectURL(url);
  created.clear();
}

export function mimeOfPath(path: string): string {
  const dot = path.lastIndexOf('.');
  const extension = dot < 0 ? '' : path.slice(dot).toLowerCase();
  switch (extension) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.svg':
      return 'image/svg+xml';
    case '.css':
      return 'text/css';
    case '.js':
      return 'text/javascript';
    case '.json':
      return 'application/json';
    case '.html':
      return 'text/html';
    case '.woff2':
      return 'font/woff2';
    case '.woff':
      return 'font/woff';
    case '.ttf':
      return 'font/ttf';
    case '.otf':
      return 'font/otf';
    default:
      return 'application/octet-stream';
  }
}

/** Trigger a download of package bytes. The bytes are handed over unchanged. */
export function downloadBytes(bytes: Uint8Array, fileName: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([bytes as unknown as BlobPart], { type: mime }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
