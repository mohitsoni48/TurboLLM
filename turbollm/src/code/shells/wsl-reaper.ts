import { randomBytes } from 'node:crypto'

// Light module (plan rule 11): only node built-ins, ./shell-ref and ./types. boot.ts and session-release.ts import
// it, so nothing here may reach a launch strategy, robust-bash or pi.

/** Tags every process of one WSL command (exported to the command's environment and named in its pidfile). */
export const KILL_TOKEN_RE = /^[0-9a-f]{16}$/

export function newKillToken(): string {
  return randomBytes(8).toString('hex')
}
