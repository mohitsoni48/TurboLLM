import { authHeaders } from './api'

/** A spoken reply's saved clip, as the player plays it when the live audio did not all arrive: a stored reference is
 *  read from the attachment route (as AttachmentImage does), an inline one from itself. */
export function fetchReplyClip(attachment: string): Promise<ArrayBuffer> {
  const url = attachment.startsWith('attachment:') ? `/api/v1/attachments/${encodeURIComponent(attachment.slice('attachment:'.length))}` : attachment
  return fetch(url, { headers: authHeaders() }).then((res) => (res.ok ? res.arrayBuffer() : Promise.reject(new Error(`status ${res.status}`))))
}
