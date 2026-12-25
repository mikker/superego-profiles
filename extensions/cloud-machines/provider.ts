// The seam between cloud-machines and whoever runs its VMs: a small interface with nothing provider-shaped above it.
// One implementation (cubicle.ts). A provider never sees a Superego machine, a project or a thread: Boxes, commands
// run in them, their disks saved as snapshots, and the named sets of variables they're given (environments).

/** How a Box stands. `asleep`: paused (memory kept, nothing billed); `gone`: deleted or never there. */
export type BoxState = 'starting' | 'running' | 'pausing' | 'asleep' | 'deleting' | 'failed' | 'unknown'

export type Box = {
  id: string
  name: string
  size: string
  state: BoxState
  labels: Record<string, string>
  environment: string | null
  /** When the provider deletes it for being idle (a paused Box on a plan that expires them), ms since the epoch. */
  expiresAt: number | null
  /** Asleep with its memory: false once its disk was changed under it (a snapshot put back), or its memory let go. */
  memorySaved: boolean
  /** What `ssh` reaches it at (`user@host`), with the user's own key; null until the provider says. */
  sshTarget: string | null
  /** Its user's home folder, where commands start. */
  home: string
  failure: string | null
}

export type CommandState = 'pending' | 'running' | 'complete' | 'timeout' | 'cancelled' | 'failed'
export type Command = { id: string; state: CommandState; exitCode: number | null; failure: string | null }
export type Ran = { exitCode: number | null; stdout: string; state: CommandState; failure: string | null }

export type RunOptions = {
  /** Variables for this command alone: never secrets (a provider may keep its history). */
  env?: Record<string, string>
  timeoutSeconds?: number
  /** Retrying with the same key never runs it twice. */
  key?: string
}

export type Snapshot = { id: string; name: string; state: 'pending' | 'complete' | 'failed'; size: string; failure: string | null; createdAt: number }

export type Size = { id: string; label: string; dollarsPerHour: number }

/** A named set of variables: what they're called, never what they hold. */
export type Environment = { name: string; variables: string[] }

export type NewBox = {
  name: string
  size: string
  labels: Record<string, string>
  environment?: string
  /** A snapshot to start from (disk only); else the provider's plain image. */
  template?: string
  idleSeconds: number
  /**
   * Asked again with the same key and the same everything, it's the Box made before, never a second: how what became
   * of a create whose answer never came (`ProviderError.unsettled`) is found out.
   */
  key: string
}

export interface Provider {
  /** What it's recorded by, with every machine, template and key. */
  readonly id: string
  readonly name: string
  /** Whose account the key is for, by an id that stays: a Box one account can't see may be another's, not gone. */
  account(): Promise<string>
  sizes(): Size[]
  /** What this account may have at once: snapshots saved (null: no limit). */
  limits(): Promise<{ snapshots: number | null; sizes: string[] }>
  environments(): Promise<Environment[]>
  /** The ssh gateway's host and its public key (`ssh-ed25519 AAAA…`), to pin before the first connection; null if not said. */
  hostKey(): Promise<{ host: string; publicKey: string } | null>
  /** Made (or, with the same key, the one made before), as it is now: perhaps still starting. Wait with `running`. */
  create(box: NewBox): Promise<Box>
  /** Once it runs; a Box that failed throws with the provider's reason, one still starting after a while too. */
  running(id: string): Promise<Box>
  /** null when it's gone. */
  get(id: string): Promise<Box | null>
  /** The Boxes carrying every one of `labels`. */
  list(labels: Record<string, string>): Promise<Box[]>
  start(id: string): Promise<Box>
  pause(id: string): Promise<Box>
  remove(id: string): Promise<void>
  setIdle(id: string, seconds: number | null): Promise<void>
  /** `bytes` as the file at `path` (from its home) there, its owner's alone to read, in place of what was there. */
  write(id: string, path: string, bytes: Uint8Array): Promise<void>
  /** A short command, waited for (a minute at most), its output whole. */
  exec(id: string, argv: string[], options?: RunOptions): Promise<Ran>
  /** A long one, started: follow it with `output` and `command`. */
  run(id: string, argv: string[], options?: RunOptions): Promise<Command>
  command(id: string, command: string): Promise<Command>
  /** Its output from byte `offset`, as it comes, until it ends (or `signal`). */
  output(id: string, command: string, offset: number, signal?: AbortSignal): AsyncIterable<Uint8Array>
  cancel(id: string, command: string): Promise<void>
  snapshot(id: string, name: string, key: string): Promise<Snapshot>
  snapshotGet(id: string): Promise<Snapshot | null>
  snapshotRemove(id: string): Promise<void>
  snapshots(): Promise<Snapshot[]>
}

/**
 * A provider's failure: `code` its own word for it (`quota_exceeded`, `not_found`), `status` the HTTP one (0: no
 * answer came). `unsettled`: what was asked may have been done all the same.
 */
export class ProviderError extends Error {
  readonly status: number
  readonly code: string
  readonly reason: string | undefined
  get unsettled() { return this.status === 0 || (this.status >= 500 && this.code !== 'capacity' && this.code !== 'unavailable') }
  constructor(message: string, status: number, code: string, reason?: string) {
    super(message)
    this.status = status
    this.code = code
    this.reason = reason
  }
}

export const ended = (state: CommandState) => state !== 'pending' && state !== 'running'
