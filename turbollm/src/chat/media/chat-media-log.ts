// The chat's log line for each generation job it creates (MGCH-C-003.7, MGCH-C-110): the job ID and the output choice
// (`auto` for a generate call the model made, `image` or `video` for a forced one). The prompt is added only while
// Settings > Logs keeps prompts and responses (`requestLog.captureBodies`), as every other request log line.
import type { Deps } from '../../deps'

export function logGenerationJob(d: Deps, jobId: string, output: string, prompt: string): void {
  const bodies = d.store.snapshot().requestLog.captureBodies === true
  console.log(`[chat] media job ${jobId} output ${output}${bodies ? ` prompt ${JSON.stringify(prompt)}` : ''}`)
}
