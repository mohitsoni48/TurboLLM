// The English texts of the `mgen.*` keys the daemon fills into answers (failure reasons, the deleted marker, the
// reload failure of a held chat turn). Clients localise from the key; the filled text is for API callers and logs.

const STRINGS: Record<string, string> = {
  'mgen.setup.forward_not_configured': 'No TurboLLM computer is linked for media generation.',
  'mgen.error.not_configured': 'ComfyUI is not set up.',
  'mgen.error.backend_start_failed': 'ComfyUI did not start. Check Settings > ComfyUI.',
  'mgen.error.backend_unreachable': 'ComfyUI cannot be reached at the configured address.',
  'mgen.error.backend_failed': 'ComfyUI reported an error: {detail}',
  'mgen.error.forward_unreachable': '{machine} cannot be reached.',
  'mgen.error.forward_forbidden': '{machine} does not allow media generation from this device.',
  'mgen.error.queue_full': 'The generation queue is full. Try again when a job finishes.',
  'mgen.error.field_invalid': '{field}: {rule}',
  'mgen.error.output_unsupported': 'The backend returned a file that is not an image or video.',
  'mgen.error.output_too_large': 'The backend returned a file larger than the allowed size.',
  'mgen.error.permission_denied': 'This access is not allowed to use media generation ({capability}).',
  'mgen.error.reload_failed': '{model} could not be loaded again after media generation.',
  'mgen.media.deleted': 'This media was deleted',
  'mgen.media.host_unreachable': 'Stored on {machine}, which cannot be reached now',
  'mgwf.rule.workflow_unknown': 'no {mode} workflow with this ID',
  'mgwf.rule.workflow_not_ready': 'the workflow is not ready ({readiness})',
  'mgwf.rule.out_of_workflow_range': 'must be between {min} and {max} for {workflow}',
}

/** The English text of `key` with each `{name}` replaced from `values`; the key itself when it has no text. */
export function fillString(key: string, values: Record<string, string | number> = {}): string {
  const text = STRINGS[key] ?? key
  return text.replace(/\{([a-z_]+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole))
}
