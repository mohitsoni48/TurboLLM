// The judge of a refused prompt's job reason (vector chef_refusal_reason_judge, CHEF-C-063): the reason names the
// engine's error type and each node ID as a whole number, and holds no request value.
export interface ReasonVerdict {
  verdict: 'pass' | 'fail'
  violations: string[]
}

export function judgeRefusalReason(refusal: { error_type: string; node_ids: string[] }, requestValues: string[], reason: string): ReasonVerdict {
  const violations: string[] = []
  if (requestValues.some((value) => value !== '' && reason.includes(value))) violations.push('request_value')
  if (refusal.node_ids.some((id) => !new RegExp(`(^|\\D)${id}(\\D|$)`).test(reason))) violations.push('missing_node')
  if (!reason.includes(refusal.error_type)) violations.push('no_error_type')
  return { verdict: violations.length === 0 ? 'pass' : 'fail', violations }
}
