// Whether this page's credential has configuration access, learnt from the settings read (the daemon refuses it
// without config:write). The same query as useSettings, so it is read once and shared; 'unknown' until it settles.
import { useQuery } from '@tanstack/react-query'
import { getSettings } from './api'

export type ConfigAccess = 'unknown' | 'write' | 'none'

export function useConfigAccess(): ConfigAccess {
  const query = useQuery({ queryKey: ['settings'], queryFn: getSettings, retry: false })
  if (query.isPending) return 'unknown'
  return query.isSuccess ? 'write' : 'none'
}
