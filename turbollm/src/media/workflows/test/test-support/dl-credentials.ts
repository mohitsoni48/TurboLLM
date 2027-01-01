// The credentials of checks.md contract:mgwf-capability-routes and flow:mgwf-link-read-only for the workflow routes:
// a remote-access credential with a grant arriving on the remote-access ingress (multipart calls included), and a
// Turbo Link token through the façade (`/api/link/v1`). The config write refusal is the credential middleware's
// generic 403 naming the capability (auth.ts lanAuth remote branch).
import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import { ContractClient, type CallResult } from '../../../test/test-support/contract-client'
import { IngressCaller, parseBody } from '../../../test/test-support/store-access'
import { WorkflowClient } from './workflow-client'
import type { WorkflowWorld } from './workflow-world'

/** A remote-access credential with `capabilities`, closed in teardown. */
export function remoteCaller(t: TestContext, world: WorkflowWorld, capabilities: string[]): IngressCaller {
  const caller = IngressCaller.open(world.daemon, capabilities)
  t.after(() => caller.close())
  return caller
}

/** The workflow routes as a remote-access credential, JSON and multipart alike. */
export function remoteWorkflows(caller: IngressCaller): WorkflowClient {
  return new WorkflowClient(async (method, path, body) => {
    if (!(body instanceof FormData)) return caller.call(method, `/api/v1${path}`, body)
    const res = await caller.response(method, `/api/v1${path}`, { body: body as never })
    const parsed = parseBody(await res.text())
    return { status: res.status, body: parsed as never, failure: (parsed.error as CallResult['failure']) ?? null }
  })
}

/** The workflow routes as a Turbo Link token through the façade. */
export function facadeWorkflows(world: WorkflowWorld, token: string): WorkflowClient {
  const facade = ContractClient.linkFacade(world.daemon.origin, token)
  return new WorkflowClient((method, path, body) => facade.call(method, path, body))
}

/** Fails unless `answer` is the credential middleware's refusal naming `config:write`. */
export function assertConfigWriteRefused(answer: CallResult<unknown>, what: string): void {
  const error = (answer.body as { error?: { capability?: string } }).error
  assert.deepEqual({ status: answer.status, capability: error?.capability }, { status: 403, capability: 'config:write' }, `${what} is refused naming config:write`)
}
