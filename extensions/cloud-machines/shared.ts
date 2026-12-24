// What both halves agree on: what it is, its settings' keys, its actions and values, and a cloud machine as the
// daemon keeps it and the window shows it.
import type { ExtensionAbout } from 'superego'

export const about = {
  name: 'cloud-machines', version: '0.2.0', api: '^5.96', title: 'Cloud machines', group: 'around',
  description: 'Cloud VMs as Superego machines, prepared for a project by its .agents/setup, asleep when nothing works there (Cubicle).',
} satisfies ExtensionAbout

export const KEY = {
  /** Where Cubicle's key was before each provider had its own: moved from there. */
  apiKey: 'cloud-machines.api-key',
  /** A provider's key, by its id. */
  cubicle: 'cloud-machines.cubicle.api-key',
  idleMinutes: 'cloud-machines.idleMinutes',
  fromSource: 'cloud-machines.superegoFromSource',
  superego: 'cloud-machines.superegoCheckout',
  copyInstructions: 'cloud-machines.copyInstructions',
  copySkills: 'cloud-machines.copySkills',
  copyProfiles: 'cloud-machines.copyProfiles',
  copyLocal: 'cloud-machines.copyLocalInstructions',
} as const

/**
 * The project's settings, each in its Project settings: what its machines get. `environment`: '' for none; unset, a
 * thread's first VM asks. `template`: whether the disk after setup may be saved as one.
 */
export const PROJECT = { size: 'cloudSize', environment: 'cloudEnvironment', template: 'cloudTemplate' } as const
/** Where they were, all in one: moved from there. */
export const OLD_PROJECT_SETTING = 'cloudMachines'

export const ACTIONS = {
  create: 'cloud-machines.create', retry: 'cloud-machines.retry', remove: 'cloud-machines.delete',
  removeLeft: 'cloud-machines.deleteLeftBehind', sleep: 'cloud-machines.sleep', setup: 'cloud-machines.runSetup',
  update: 'cloud-machines.updateSuperego', rebuild: 'cloud-machines.rebuild', forget: 'cloud-machines.deleteTemplate',
} as const
export const METHODS = { options: 'cloud-machines.options', log: 'cloud-machines.log', work: 'cloud-machines.work' } as const
/** The settings section of what's copied to new machines, and what the window draws of it (`copies`). */
export const COPIES = 'cloud-machines.copies'
export type CopyRow = { key: string; title: string; detail: string; on: boolean; missing?: true }

export const VALUE = 'cloud-machines.machines'
export const PAGE = 'cloud-machines.page'

/**
 * What a machine's thread should know of it that doesn't stop it, by the machine's id: for the window to say in the
 * thread, found by its owner's name alone (`<MachineEntry.owner>.notes`, this computer's value). `id`: this occurrence,
 * so one put away stays so and the next is said. `log`: a method of this computer's answering `{ text }`, what it printed
 * (which may hold a secret: shown to the user as they ask, kept nowhere).
 */
export const NOTES = 'cloud-machines.notes'
export type MachineNote = { id: string; title: string; detail?: string; log?: { method: string; params: { id: string; kind: string } } }

/** The label every Box it makes carries, its value this daemon's machine id: what it lists, sleeps and deletes by. */
export const LABEL = 'superego-cloud-machines'
export const RECORD_LABEL = 'superego-cloud-machine'

/** The providers there are, by the id each is recorded under: what the user calls them. */
export const PROVIDER_NAMES: Record<string, string> = { cubicle: 'Cubicle' }
export const KIND_ICON = 'cloud'

/** What Delete's dialog says of a machine: what isn't landed (and whether that's as of now), what works there now. */
export type Before = { work: Work | null; fresh: boolean; failed?: string; working: string[]; waiting: string[] }

/** How a machine reads in the list. */
export type Shown = 'creating' | 'setting up' | 'awake' | 'asleep' | 'waking' | 'updating' | 'setup failed' | 'failed' | 'deleting' | 'unknown' | 'template'

export type Step = 'box' | 'claim' | 'tools' | 'superego' | 'base-template' | 'checkout' | 'setup' | 'project-template' | 'copies' | 'daemon' | 'resume' | 'add' | 'discard'
export const STEP_WORDS: Record<Step, string> = {
  box: 'Creating the Box', claim: 'Claiming it', tools: 'Installing the basics', superego: 'Installing Superego',
  'base-template': 'Saving the base template', checkout: 'Copying the checkout', setup: 'Running .agents/setup',
  'project-template': 'Saving the project template', copies: 'Copying your own files', daemon: 'Starting Superego', resume: 'Running .agents/resume',
  add: 'Adding it', discard: 'Removing the builder',
}

export type StepLog = { step: Step; state: 'running' | 'done' | 'failed' | 'skipped'; at: number; note?: string }

/** What a checkout there has that isn't landed, as last looked at. */
export type Work = { at: number; branches: string[]; dirty: string[]; sessions?: number }

/** A cloud machine as the window gets it. */
export type MachineView = {
  id: string
  name: string
  shown: Shown
  size: string
  project?: { id?: string; name: string }
  provider: string
  /** The core has the say over it: it wakes and deletes it. */
  owned?: true
  /** The one thread it's for (a start's id until it's one). */
  thread?: string
  environment?: string
  link?: string
  steps: StepLog[]
  error?: string
  /** What's off but doesn't stop it: setup failed, resume failed, a template not saved, deletion near. */
  warnings: string[]
  /** Dollars so far, estimated from the time it was seen awake at its size's rate. */
  cost: number
  setup?: { state: 'running' | 'ok' | 'failed'; at: number; code?: number | null }
  work?: Work
  expiresAt?: number | null
  template?: boolean
  retry?: 'create' | 'wake'
  /** Deleted from here, as it is: it never got to be a machine. One that did is put away by the core. */
  removable?: true
  /** Whether `work` was read since it last slept. */
  workFresh?: boolean
}

export type TemplateView = { snapshot: string; provider: string; kind: 'base' | 'project'; project?: string; projectName?: string; size: string; createdAt: number; state: string }

export type Overview = { configured: boolean; problem?: string; machines: MachineView[]; templates: TemplateView[]; left?: { provider: string; box: string; name: string }[] }

export type Options = {
  projects: { id: string; name: string; size?: string; environment?: string | null; saveTemplate?: boolean }[]
  sizes: { id: string; label: string; dollarsPerHour: number }[]
  environments: string[]
  problem?: string
}

export const sizeOrder = ['small', 'default', 'large', 'xlarge']
/** What it cost so far, to the cent; less than one is said as that. */
export const dollars = (n: number) => n > 0 && n < 0.01 ? '<$0.01' : `$${n.toFixed(2)}`
