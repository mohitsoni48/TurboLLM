import { useEffect } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ApiError } from './api'
import { COMPUTER_URL, getOverview, getRun, getRuns } from './computer-api'
import { useSettings } from './queries'
import { subscribeSse } from './sse'

const KEY = ['computer'] as const

/** `undefined` until the setting is known. */
export function useComputerEnabled(): boolean | undefined {
  const { data } = useSettings().query
  return data ? data.experimental?.computer === true : undefined
}

export const useComputerOverview = (enabled: boolean) =>
  useQuery({ queryKey: [...KEY, 'overview'], queryFn: getOverview, enabled })

export const useComputerRuns = () => useQuery({ queryKey: [...KEY, 'runs'], queryFn: getRuns })

export const useComputerRun = (runId: string | undefined) =>
  useQuery({ queryKey: [...KEY, 'run', runId], queryFn: () => getRun(runId as string), enabled: !!runId })

/** Reads everything again whenever the daemon says something changed, and after a reconnect. */
export function useComputerEvents(enabled: boolean): void {
  const client = useQueryClient()
  useEffect(() => {
    if (!enabled) return
    const read = () => { void client.invalidateQueries({ queryKey: KEY }) }
    return subscribeSse(`${COMPUTER_URL}/events`, read, { onOpen: read })
  }, [enabled, client])
}

/** A change on the daemon: what is shown is read again, and a refusal is said. */
export function useComputerAction<T>(run: (input: T) => Promise<unknown>) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: run,
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'That did not work.'),
    onSettled: () => client.invalidateQueries({ queryKey: KEY }),
  })
}
