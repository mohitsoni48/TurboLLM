// Whether this page's credential has configuration access, learnt from the credential read (`GET
// /api/v1/auth/whoami`, CHEF-C-091): `write` when it lists config:write, `none` when it does not or the read fails,
// and `unknown` until it answers. Read once per session and shared by every caller.
import { useQuery } from '@tanstack/react-query'
import { getWhoami, type Whoami } from './api'

export type ConfigAccess = 'unknown' | 'write' | 'none'

export const WHOAMI_QUERY_KEY = ['auth', 'whoami'] as const

export function useConfigAccess(): ConfigAccess {
  const query = useQuery({ queryKey: WHOAMI_QUERY_KEY, queryFn: getWhoami, staleTime: Number.POSITIVE_INFINITY, retry: false })
  if (query.isPending) return 'unknown'
  return query.isSuccess && listsConfigWrite(query.data) ? 'write' : 'none'
}

/** Whether the credential read's answer lists config:write; an answer without a list lists nothing. */
function listsConfigWrite(answer: Whoami): boolean {
  return Array.isArray(answer.capabilities) && answer.capabilities.includes('config:write')
}
