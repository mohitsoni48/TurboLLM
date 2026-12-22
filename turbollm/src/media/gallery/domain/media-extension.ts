// The file extension of a stored media type (SF-10: JPEG is `.jpg`), for download names and export entries.

const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
}

export function mediaExtension(contentType: string): string {
  return EXTENSIONS[contentType] ?? 'bin'
}
