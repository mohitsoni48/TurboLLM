import { useOnboardingState } from '../onboarding-queries'

/** Whether the first-run wizard is still due: unfinished on an install that never loaded a model. App.tsx's
 *  OnboardingGate sends every route but /models back to it meanwhile. False until the daemon has answered. */
export function useFirstRunPending(): boolean {
  const { data } = useOnboardingState()
  return data !== undefined && data.status === 'pending' && !data.everLoadedModel
}
