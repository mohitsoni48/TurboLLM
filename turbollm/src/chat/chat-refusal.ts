// The one body of a chat route refusal (CHEF-C-010, CHEF-C-011, CHEF-C-101): `{ error: { code, message } }`; a refusal
// whose cause is media generation keeps the parent's category, reason and what it names, with `code` set to the
// category, `message` to the reason and the parent's reason string key moved to `reason_key`. The media routes keep the
// parent's own body (media/http/refusal.ts failureBody), and the chat routes keep their own status table.
import type { MediaFailureBody } from '../media/http/refusal'

export interface ChatRefusalBody {
  error: { code: string; message: string }
}

export interface ChatMediaRefusalBody {
  error: ChatRefusalBody['error'] & { category: string; reason: string; reason_key: string } & Omit<MediaFailureBody['error'], 'category' | 'code' | 'reason'>
}

/** The chat routes' statuses for a media refusal; any other category answers 503 (CHEF-PLAN-SF-13). */
const CHAT_MEDIA_STATUS: Readonly<Record<string, number>> = { invalid_input: 400, permission_denied: 403, queue_full: 429, mode_not_served: 422 }

export function chatRefusalBody(code: string, message: string): ChatRefusalBody {
  return { error: { code, message } }
}

/** The chat routes' body for the parent's refusal `parentBody` (media/http/refusal.ts failureBody). */
export function mediaRefusalBody(parentBody: MediaFailureBody): ChatMediaRefusalBody {
  const { category, code: reasonKey, reason, ...named } = parentBody.error
  return { error: { code: category, message: reason, category, reason, reason_key: reasonKey, ...named } }
}

export function chatRefusalStatus(category: string): number {
  return CHAT_MEDIA_STATUS[category] ?? 503
}
