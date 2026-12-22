// The model side of a mode as the default and imported workflows need it (MGWF-C-028, MGWF-C-030): which workflow's
// missing files the row is about, whether TurboLLM can place them, and every workflow on the manual route.
import type { ManualEntry, ManualFile, ModeModels } from '../../contract/media-workflows'
import type { Mode } from '../domain/values'
import type { ModelFileEntry } from './domain/workflow-record'
import type { DefaultNow, WorkflowNow } from './workflow-catalog'

export interface ModeView {
  defaultNow: DefaultNow
  active: WorkflowNow
  imported: WorkflowNow[]
}

/** The default version whose files a download places: the newer one waiting for its models, else the one in effect. */
export function downloadTarget(view: ModeView): WorkflowNow {
  return view.defaultNow.waiting ?? view.defaultNow
}

/** The manifest entries of the target's missing files. */
export function missingEntries(target: WorkflowNow): ModelFileEntry[] {
  if (target.readiness.state !== 'models_missing') return []
  const missing = new Set(target.readiness.missingModels.map((file) => `${file.folderKind}/${file.name}`))
  return target.record.models.filter((model) => missing.has(`${model.folderKind}/${model.name}`))
}

/** Route, manual files and manual list of a mode (without the download set and removal, which the caller adds). */
export function modelRoute(mode: Mode, view: ModeView, local: boolean): Pick<ModeModels, 'route' | 'manualReason' | 'manualFiles' | 'manual'> {
  const manual: ManualEntry[] = view.imported.filter((w) => w.readiness.state === 'models_missing').map(importedEntry)
  const target = downloadTarget(view)
  const fromDefault = missingEntries(target)
  if (fromDefault.length > 0 && !local) manual.unshift({ workflowId: `default.${mode}`, reason: 'mgwf.manual.reason_remote', files: fromDefault.map(manifestFile) })
  const activeImported = view.active.record.kind === 'imported' && view.active.readiness.state === 'models_missing'
  if (activeImported) return { route: 'manual', manualReason: 'imported', manualFiles: importedEntry(view.active).files, manual }
  if (fromDefault.length === 0) return { route: null, manualReason: null, manualFiles: [], manual }
  if (local) return { route: 'download', manualReason: null, manualFiles: [], manual }
  return { route: 'manual', manualReason: 'remote', manualFiles: fromDefault.map(manifestFile), manual }
}

function importedEntry(workflow: WorkflowNow): ManualEntry {
  const files: ManualFile[] = workflow.readiness.missingModels.map((file) => ({ name: file.name, folderKind: file.folderKind, source: null }))
  return { workflowId: workflow.record.id, reason: 'mgwf.manual.reason_imported', files }
}

function manifestFile(model: ModelFileEntry): ManualFile {
  return { name: model.name, folderKind: model.folderKind, source: model.address }
}
