import { toast } from '../components/ui/sonner'
import { useBackendInstall, useEngineBackends } from './queries'

/** Installs the llama.cpp build the first-run seed tries first on this hardware. Asks the daemon again, on the click,
 *  for a build it could not read; a refusal is shown as a toast. */
export function useRecommendedEngineInstall(): { install: () => Promise<void>; busy: boolean } {
  const mutation = useBackendInstall().backend
  const backends = useEngineBackends(false)
  const install = async () => {
    const known = backends.data ? backends : await backends.refetch()
    const backend = known.data?.seedBackend
    if (backend) mutation.mutate(backend, { onError: (error: Error) => toast.error(error.message) })
    else toast.error(known.error?.message ?? 'Could not find out which engine to install. Try again.')
  }
  return { install, busy: mutation.isPending || backends.isFetching }
}
