// store-app.js — what differs when the desktop app was installed from the Microsoft Store. Electron-free, so it can be
// tested under plain `node --test`; main.js asks `process.windowsStore`, which Electron sets in a Store package.
//
// The Store updates the app itself, so the app's own updater stays off there. And its policy 10.1.5 wants the user's
// consent before an app fetches add-ons, so the first engine is downloaded only after a yes. Every other install keeps
// downloading it on its first run without asking (ADR-024).

const ENGINE_QUESTION = {
  type: 'question',
  title: 'TurboLLM',
  message: 'Download an engine now?',
  detail:
    'TurboLLM needs an engine, a separate program, to run AI models. It will pick the llama.cpp build that fits ' +
    'your computer and download it from GitHub. The download can be several hundred MB.\n\n' +
    'If you choose Not now, TurboLLM still opens, and you can add an engine later on the Engines screen.',
  buttons: ['Download', 'Not now'],
  defaultId: 0,
  cancelId: 1,
  noLink: true,
}

/** Whether the daemon would download its default engine at this start (turbollm/src/engines/seed.ts), judged from the
 *  text of its config.json: '' when there is none yet. A file that cannot be parsed counts as a first run. */
function needsFirstEngine (configText) {
  try {
    const config = JSON.parse(configText)
    const known = [config.engines, config.customEngineSources].some((list) => Array.isArray(list) && list.length > 0)
    return config.defaultEngineSeeded !== true && !known
  } catch {
    return true
  }
}

/** Asks for the first engine when one is needed; resolves to whether the user said no. `ask` is Electron's
 *  dialog.showMessageBox. A question that could not be shown is not a yes. */
async function engineDeclined ({ configText, ask }) {
  if (!needsFirstEngine(configText)) return false
  try {
    return (await ask(ENGINE_QUESTION)).response !== 0
  } catch (err) {
    console.error('Could not ask about the first engine:', err.message)
    return true
  }
}

/** What the daemon is told through its environment (turbollm/src/util/boot-env.ts). */
function storeDaemonEnv (declined) {
  return { TURBOLLM_STORE_APP: '1', ...(declined ? { TURBOLLM_ENGINE_DECLINED: '1' } : {}) }
}

module.exports = { ENGINE_QUESTION, engineDeclined, needsFirstEngine, storeDaemonEnv }
