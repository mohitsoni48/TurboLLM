// What a forwarding device shows when the media host cannot store an import's media (MGGL-C-053, MGGL-C-110): the
// dialog string by refusal category, its parameters, the settings link and the three choices, and the items already
// registered on the host that must be deleted there.

export interface ImportRefusalInput {
  category: string
  machine: string | null
  registered_so_far: string[]
}

export type ImportRefusalAnswer =
  | { proceed: true }
  | {
      proceed: false
      chat_created: false
      delete_on_host: string[]
      message: string
      params: Record<string, string>
      settings_link: string | null
      choices: string[]
    }

const CHOICES = ['mggl.import.without_media', 'mggl.import.retry', 'mggl.import.cancel']

const MESSAGES: Record<string, string> = {
  forward_unreachable: 'mggl.import.media_unreachable',
  forward_not_configured: 'mggl.import.media_not_linked',
  forward_forbidden: 'mggl.import.media_forbidden',
}

export function importRefusal(input: ImportRefusalInput): ImportRefusalAnswer {
  if (input.category === 'ready') return { proceed: true }
  const notLinked = input.category === 'forward_not_configured'
  return {
    proceed: false,
    chat_created: false,
    delete_on_host: [...input.registered_so_far],
    message: MESSAGES[input.category] ?? MESSAGES.forward_unreachable,
    params: notLinked || !input.machine ? {} : { machine: input.machine },
    settings_link: notLinked ? 'mgen.setup.open_link_settings' : null,
    choices: [...CHOICES],
  }
}

/** Whether an availability state is one the import refuses with (any state but `ready`). */
export function refusalCategoryOf(state: string): string {
  return state in MESSAGES ? state : 'forward_unreachable'
}
