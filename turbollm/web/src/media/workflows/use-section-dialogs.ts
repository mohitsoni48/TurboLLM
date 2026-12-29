// Which dialog of the Workflows section is open and the file pick that opens a mapping step: an import, or the
// replacement of an imported workflow's file (MGWF-C-040, MGWF-C-047, MGWF-W-001).
import type { WorkflowCapability, WorkflowMode } from '@contract/media-workflows'
import { useRef, useState } from 'react'
import { workflowApi } from '../../lib/mgwf-api'
import type { MappingTarget } from './MappingDialog'

export type SectionDialog =
  | { kind: 'mapping'; target: MappingTarget }
  | { kind: 'download'; mode: WorkflowMode }
  | { kind: 'remove'; mode: WorkflowMode }
  | { kind: 'delete'; mode: WorkflowMode; workflow: WorkflowCapability }
  | null

export function useSectionDialogs(onError: (error: unknown) => void) {
  const [dialog, setDialog] = useState<SectionDialog>(null)
  const replacing = useRef<{ mode: WorkflowMode; workflow: WorkflowCapability } | null>(null)

  /** A file picked or dropped: an import, or the file replacing the workflow whose Replace file was activated. */
  const takeFile = (file: File) => {
    const replace = replacing.current
    replacing.current = null
    if (!replace) {
      workflowApi
        .importFile(file)
        .then((staged) => setDialog({ kind: 'mapping', target: { kind: 'import', staged } }))
        .catch(onError)
      return
    }
    Promise.all([workflowApi.editable(replace.workflow.id), workflowApi.replaceFile(replace.workflow.id, file)])
      .then(([current, staged]) => {
        const merged = { ...current, ...staged, ranges: staged.ranges ?? current.ranges, frames: staged.frames ?? current.frames }
        setDialog({ kind: 'mapping', target: { kind: 'edit', workflowId: replace.workflow.id, mode: replace.mode, name: replace.workflow.name, staged: merged } })
      })
      .catch(onError)
  }

  const edit = (mode: WorkflowMode, workflow: WorkflowCapability) => {
    workflowApi
      .editable(workflow.id)
      .then((staged) => setDialog({ kind: 'mapping', target: { kind: 'edit', workflowId: workflow.id, mode, name: workflow.name, staged } }))
      .catch(onError)
  }

  return {
    dialog,
    open: setDialog,
    close: () => setDialog(null),
    takeFile,
    edit,
    /** An import or a drop is not the awaited replacement: a cancelled file picker says nothing, so it is dropped here. */
    cancelReplace: () => {
      replacing.current = null
    },
    replaceNext: (mode: WorkflowMode, workflow: WorkflowCapability) => {
      replacing.current = { mode, workflow }
    },
  }
}
