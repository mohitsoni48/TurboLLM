// The daemon of flow:dlsf-run-log-save and flow:dlsf-run-log-remote, run as its own process by run-log-world.ts with
// `npx tsx web/e2e/dlsf/test/daemon-launch.ts <variant>` from turbollm/. An inert test daemon (loopback only, temp data
// folder, no engine) whose model folder holds one chat model and whose auto-tune has finished on it:
// - `finished`: the result is held for the results dialog and the run log is recorded (the auto-tune fixture);
// - `held-result`: the result is held, read back after a restart, with no run log (the no-log case of DLSF-C-030.2).
// The held result is written in its persisted form (bench-result.json) between two boots, as a restart reads it.
// Prints one `DLSF_DAEMON <json>` line once ready and stops the daemon when its standard input closes.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { recordFinishedRunLog, FINISHED_RUN_LOG } from '../../../../src/api/test/test-support/run-log-fixture'
import { provisionTunnelApiKey } from '../../../../src/auth'
import { bootFromConfigDir } from '../../../../src/media/test/test-support/store-access'
import { bootTestDaemon } from '../../../../src/test-support/test-daemon'
import { heldResultFile, type LaunchedDaemon, READY_LINE, type DaemonVariant } from './launch-contract'

// An MLX model folder: the scanner reads it without the native core (a GGUF needs the core's parser, which the
// test machine's stand-in core refuses, and an unreadable model's "Load settings" is disabled).
const MODEL_FOLDER = 'dlsf-tune-4bit-mlx'
const MODEL_CONFIG = { model_type: 'llama', num_hidden_layers: 2, hidden_size: 256, num_attention_heads: 4, max_position_embeddings: 8192 }
const MODEL_WEIGHTS_BYTES = 2 * 1024 * 1024
const MODEL_TOKENIZER = { chat_template: "{% for m in messages %}{{ m['content'] }}{% endfor %}" }

async function launch(variant: DaemonVariant): Promise<void> {
  const first = await bootTestDaemon((c) => {
    c.daemon.requireApiKey = true
  })
  const modelKey = await scanModel(first)
  await first.stop()
  writeFileSync(join(first.dataDir, 'bench-result.json'), JSON.stringify(heldResultFile(modelKey)))

  const daemon = await bootFromConfigDir(first.dataDir, { platform: 'desktop' })
  await daemon.deps.scanner.rescan()
  if (!daemon.deps.bench.status().done) throw new Error('the held auto-tune result was not restored')
  if (variant === 'finished') recordFinishedRunLog(daemon.deps.bench, { ...FINISHED_RUN_LOG, modelKey })
  const launched: LaunchedDaemon = {
    origin: daemon.origin,
    dataDir: first.dataDir,
    modelKey,
    remoteKey: provisionTunnelApiKey(daemon.deps, 'dlsf-remote-browser'),
  }
  process.stdout.write(`${READY_LINE} ${JSON.stringify(launched)}\n`)
  process.stdin.resume()
  process.stdin.on('end', () => {
    daemon.stop().then(
      () => process.exit(0),
      (error: unknown) => {
        process.stderr.write(`stopping the daemon failed: ${String(error)}\n`)
        process.exit(1)
      },
    )
  })
}

async function scanModel(daemon: Awaited<ReturnType<typeof bootTestDaemon>>): Promise<string> {
  const folder = join(daemon.dataDir, 'models', MODEL_FOLDER)
  mkdirSync(folder)
  writeFileSync(join(folder, 'config.json'), JSON.stringify(MODEL_CONFIG))
  writeFileSync(join(folder, 'model.safetensors'), Buffer.alloc(MODEL_WEIGHTS_BYTES, 1))
  writeFileSync(join(folder, 'tokenizer_config.json'), JSON.stringify(MODEL_TOKENIZER))
  await daemon.deps.scanner.rescan()
  const model = daemon.deps.scanner.list().models.find((m) => m.path.endsWith(MODEL_FOLDER))
  if (!model) throw new Error(`the scanner did not list ${MODEL_FOLDER}: ${JSON.stringify(daemon.deps.scanner.list().models.map((m) => m.path))}`)
  if (model.parseError) throw new Error(`the scanner could not read ${MODEL_FOLDER}: ${model.parseError}`)
  return model.key
}

const variant = process.argv[2]
if (variant !== 'finished' && variant !== 'held-result') throw new Error(`unknown daemon variant ${variant}`)
launch(variant).catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`)
  process.exit(1)
})
