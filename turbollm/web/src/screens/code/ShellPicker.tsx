import { useCallback, useEffect, useState } from 'react'
import { Check, ChevronDown, FolderOpen, RefreshCw, TerminalSquare } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../../components/ui/dropdown-menu'
import { getCodeShells } from '../../lib/code-api'
import type { CodeShellsResponse, ShellFamily, ShellOption } from '../../lib/code-types'

type ShellChoice = Pick<ShellOption, 'ref' | 'label' | 'family' | 'detail'>

const AUTOMATIC: ShellChoice = { ref: 'auto', label: 'Automatic', family: 'auto' }

const FAMILY_ORDER: readonly ShellFamily[] = ['auto', 'wsl', 'msys', 'posix', 'powershell']

const CUSTOM_REF_PREFIX = 'custom:'

export interface ShellPickerProps {
  value: string
  options: ShellOption[]
  canUseCustom: boolean
  loading: boolean
  onChange(ref: string): void
  onRefresh(): void
  onCustom(): void
  /** A custom path validated for this launch only; shown and selectable beside the detected shells. */
  extraOption?: ShellOption
}

/** Which shell a Code session's commands run in. The screen owns the data; this only shows it. */
export function ShellPicker({ value, options, canUseCustom, loading, onChange, onRefresh, onCustom, extraOption }: ShellPickerProps) {
  const groups = groupByFamily(choicesFor(options, extraOption))
  const selected = groups.flat().find((choice) => choice.ref === value)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="Shell"
          title={selected?.detail ?? 'Shell this session runs commands in'}
          className="inline-flex items-center gap-1.5 rounded-full border border-border bg-panel-2 px-2.5 py-1 text-[12px] leading-none text-muted transition-colors hover:border-border-strong hover:text-ink"
        >
          <TerminalSquare size={12} className="shrink-0" />
          {selected?.label ?? unlistedShellLabel(value)}
          <ChevronDown size={11} className="text-faint" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {groups.map((group, index) => (
          <ShellGroup key={group[0].family} choices={group} value={value} onChange={onChange} separated={index > 0} />
        ))}
        {loading && <div className="px-2 py-1.5 text-[12px] text-faint">Detecting shells…</div>}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onRefresh}>
          <RefreshCw size={13} className="text-muted" />
          <span className="flex-1">Refresh</span>
        </DropdownMenuItem>
        {canUseCustom && (
          <DropdownMenuItem onSelect={onCustom}>
            <FolderOpen size={13} className="text-muted" />
            <span className="flex-1">Custom path…</span>
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The daemon's detected shells for a screen that shows a ShellPicker. Asks once when `enabled`
 *  turns on; until the answer, `catalog` is null and the picker offers Automatic. A failed request
 *  leaves it null too: Automatic always works. */
export function useShellCatalog(enabled: boolean) {
  const [catalog, setCatalog] = useState<CodeShellsResponse | null>(null)
  const [detecting, setDetecting] = useState(false)

  const detect = useCallback(async (refresh: boolean) => {
    setDetecting(true)
    try {
      setCatalog(await getCodeShells(refresh))
    } catch {
      // Keep the last answer; the picker still offers Automatic.
    } finally {
      setDetecting(false)
    }
  }, [])

  useEffect(() => {
    if (enabled) void detect(false)
  }, [enabled, detect])

  return { catalog, detecting, redetect: () => { void detect(true) } }
}

function ShellGroup({ choices, value, onChange, separated }: {
  choices: ShellChoice[]
  value: string
  onChange(ref: string): void
  separated: boolean
}) {
  return (
    <>
      {separated && <DropdownMenuSeparator />}
      {choices.map((choice) => (
        <DropdownMenuItem key={choice.ref} title={choice.detail} onSelect={() => onChange(choice.ref)}>
          <span className="min-w-0 flex-1 truncate">{choice.label}</span>
          {choice.ref === value && <Check size={13} className="shrink-0 text-accent" />}
        </DropdownMenuItem>
      ))}
    </>
  )
}

function choicesFor(options: ShellOption[], extraOption?: ShellOption): ShellChoice[] {
  const withAutomatic: ShellChoice[] = options.some((option) => option.ref === AUTOMATIC.ref) ? options : [AUTOMATIC, ...options]
  const isExtraNew = extraOption && !withAutomatic.some((choice) => choice.ref === extraOption.ref)
  return isExtraNew ? [...withAutomatic, extraOption] : withAutomatic
}

/** A custom shell the catalog does not list (yet) is named by its file name; the full path stays out of the trigger. */
function unlistedShellLabel(ref: string): string {
  if (!ref.startsWith(CUSTOM_REF_PREFIX)) return ref
  const path = ref.slice(CUSTOM_REF_PREFIX.length)
  const separator = path.includes('\\') ? '\\' : '/'
  return path.slice(path.lastIndexOf(separator) + 1)
}

function groupByFamily(choices: ShellChoice[]): ShellChoice[][] {
  return FAMILY_ORDER
    .map((family) => choices.filter((choice) => choice.family === family))
    .filter((group) => group.length > 0)
}
