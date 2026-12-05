// Wire types for choosing the Code agent's shell (GitHub #52 item 4), shared by the daemon and the web app.

export type ShellFamily = 'auto' | 'posix' | 'msys' | 'wsl' | 'powershell'

export interface ShellOption {
  /** ShellRef, e.g. 'wsl:Arch', 'msys2:clang64', 'custom:C:\\tools\\bash.exe' */
  ref: string
  /** 'WSL: Arch', 'MSYS2 CLANG64', 'Git Bash', 'PowerShell 7', 'zsh (/bin/zsh)' */
  label: string
  family: ShellFamily
  os: 'Windows' | 'Linux' | 'macOS'
  /** Path shown as a tooltip; absent for WSL. */
  detail?: string
  /** POSIX $SHELL */
  isLoginShell?: boolean
}

export interface CodeShellsResponse {
  /** Always starts with the 'auto' option. */
  shells: ShellOption[]
  /** config.code.defaultShell */
  default: string
  /** false: the UI shows the default greyed with a warning, and selects 'auto'. */
  defaultAvailable: boolean
  /** isLocalRequest(c, d) */
  canUseCustom: boolean
}

export interface ValidateShellRequest {
  path: string
}

export type ValidateShellResponse =
  | { ok: true; option: ShellOption }
  | {
      ok: false
      code: 'not_absolute' | 'not_found' | 'not_a_file' | 'not_executable' | 'unsupported_shell'
      message: string
    }
