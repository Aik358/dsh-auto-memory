/** Proposed UI-facing contract. No server protocol or implementation is required. */
import type * as ReactRuntime from 'react'
import type * as ReactDOMRuntime from 'react-dom'
import type * as ReactDOMClient from 'react-dom/client'

type Data = Record<string, unknown>
type Result<T> = T | Promise<T>
type Revision = number | string
export interface Scope {
  readonly identity: string
  readonly ws?: string
  readonly sessionId?: string
}
type Read<T = Data> = (scope: Scope) => Result<T>
type Command = (scope: Scope, body: Data) => Result<Data & {ok: boolean}>
export interface PreferenceSnapshot {
  revision: Revision
  values: Data
  defaults: Data
  policy: {
    scenarios: Record<string, Record<string, boolean>>
    links: Record<string, string>
    needsHandoff: string[]
  }
  simulated?: boolean
}
type PreferenceReceipt = {ok: true, revision: Revision, values: Data} | {ok: false, error?: string}
export interface Catalog {
  rows: Array<{path: string, label: string, kind:'notes'|'user'|'logs'|'reflections',
    scope:'user'|'project', size?: number, date?: string}>
  ws?: string
  wsBound?: boolean
  noteSessionId?: string
  notesPath?: string
  autoStats?: Data
}
export interface Source {
  scope(): Scope
  current(scope: Scope): boolean
  subscribeScope?(notify: () => void): () => void
  preferenceAccess?: {developer?: boolean, team?: boolean, skills?: boolean}
  readPreferences?: Read<PreferenceSnapshot>
  savePreferences?(scope: Scope, edit: {revision: Revision, patch: Data}): Result<PreferenceReceipt>
  catalog?: Read<Catalog>
  file?(scope: Scope, path: string): Result<{content: string, ws?: string}>
  conflicts?: Read<{pending: Data[], pendingCount?: number}>
  search?(scope: Scope, mode: string, payload: Data): Result<Data>
  sourceFile?(scope: Scope, path: string): Result<Data>
  reflect?: Read
  handoff?(scope: Scope, archive?: string): Result<Data>
  continueSession?(scope: Scope, options: {onProgress: (message: string) => void}): Result<Data>
  sources?: Read
  sourceDetails?(scope: Scope, id: string): Result<Data>
  brief?: Read
  config?: Read
  saveConfig?: Command
  importSource?: Command
  removeSource?: Command
  calendar?: Read<{entries: Data[]}>
  calendarChange?: Command
  submitDraft?(scope: Scope, kind: 'note'|'calendar', identity: string,
    draft: string | Data, body: Data): Result<{ok: boolean, result?: string, error?: string}>
  recall?: Read<{rows: Data[], health?: Data}>
  review?: Read
  feedback?: Command
  semantic?: Read
  skills?: Read
  skillChange?: Command
  storage?: Read
  indexChange?: Command
  statistics?(scope: Scope, reset: false): Result<Data>
  relationships?(scope: Scope, force: boolean): Result<{workspaces: Data[], graph?: {links: Data[]}}>
  views?: Partial<Record<'team'|'logs'|'plan'|'exportPack'|'importPack'|'diagnostics', ReactRuntime.ComponentType<any>>>
}
export interface Options {
  React: typeof ReactRuntime
  ReactDOM: Pick<typeof ReactDOMClient,'createRoot'> & Pick<typeof ReactDOMRuntime,'createPortal'>
  source: Source
  storage?: Pick<Storage,'getItem'|'setItem'>
  storageId?: string
  artwork?: (slot:string, deep:boolean) => string | undefined
  locale?: string
  tab?: string
  scale?: number
  graphDensity?: 'compact'|'standard'
  policy?: {overview?: {limit?:number, length?:number, stripBullets?:boolean}}
}
export interface Instance { unmount(): void }
declare global {
  const AutoMemoryF: {mount(container: HTMLElement, options: Options): Instance}
}
