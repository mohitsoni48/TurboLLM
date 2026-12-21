// The harness's gate-node host (checks.md, Harness): the gate node exactly as this release installs it
// (comfyui/gate-template.ts gateNodeSource, unmodified) run by python3 inside a prompt queue shaped like ComfyUI's
// (`execution.PromptQueue` with put, task_done and get_tasks_remaining; `comfy.model_management`), so a prompt passes
// through the node's enqueue and task-done hooks with its own extra data. The node's TurboLLM address is a recording
// server here, which counts every acquire and release the node sends.
import { execFile } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { gateNodeSource } from '../../../comfyui/gate-template'
import { tmpDir } from '../../../test-support/tmp'
import { writeFileAtomicSync } from '../../../util/atomic-write'

const runFile = promisify(execFile)
const PYTHON_DEADLINE_MS = 30_000

/** One item as ComfyUI's PromptQueue holds it: (number, prompt_id, prompt, extra_data, outputs_to_execute). */
export type QueueItem = [number, string, Record<string, unknown>, Record<string, unknown>, string[]]

const HOST_SOURCE = `
import importlib.util, json, sys, types

class PromptQueue:
    def __init__(self):
        self.queue = []
    def put(self, item):
        self.queue.append(item)
    def task_done(self, *args, **kwargs):
        self.queue.pop(0)
    def get_tasks_remaining(self):
        return len(self.queue)

execution = types.ModuleType('execution')
execution.PromptQueue = PromptQueue
sys.modules['execution'] = execution
comfy = types.ModuleType('comfy')
mm = types.ModuleType('comfy.model_management')
mm.unload_all_models = lambda: None
mm.soft_empty_cache = lambda: None
comfy.model_management = mm
sys.modules['comfy'] = comfy
sys.modules['comfy.model_management'] = mm

spec = importlib.util.spec_from_file_location('turbollm_gate', sys.argv[1])
node = importlib.util.module_from_spec(spec)
spec.loader.exec_module(node)

queue = PromptQueue()
with open(sys.argv[2]) as f:
    items = json.load(f)
for item in items:
    queue.put(tuple(item))
    queue.task_done()
`

/** The address the gate node calls, recording every call by path. */
export class GateCallRecorder {
  readonly calls: string[] = []
  private server: Server | null = null
  private port = 0

  get url(): string {
    return `http://127.0.0.1:${this.port}`
  }

  async start(): Promise<this> {
    const server = createServer((req, res) => {
      this.calls.push(req.url ?? '')
      req.resume()
      req.on('end', () => {
        res.setHeader('content-type', 'application/json')
        res.end('{"ok":true}')
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    this.port = (server.address() as AddressInfo).port
    this.server = server
    return this
  }

  count(path: 'acquire' | 'release'): number {
    return this.calls.filter((call) => call === `/api/v1/comfyui/${path}`).length
  }

  async stop(): Promise<void> {
    const server = this.server
    this.server = null
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

/** Runs the installed gate node over `items` (each put, then marked done), calling `recorder`. */
export async function runGateNode(recorder: GateCallRecorder, items: QueueItem[]): Promise<void> {
  const dir = tmpDir('tllm-mgen-gate-node-')
  const nodeFile = join(dir, '__init__.py')
  const hostFile = join(dir, 'prompt_queue_host.py')
  const itemsFile = join(dir, 'items.json')
  writeFileAtomicSync(nodeFile, gateNodeSource(recorder.url))
  writeFileAtomicSync(hostFile, HOST_SOURCE)
  writeFileAtomicSync(itemsFile, JSON.stringify(items))
  await runFile('python3', ['-I', '-B', hostFile, nodeFile, itemsFile], { timeout: PYTHON_DEADLINE_MS, cwd: dir })
}
