import { readFileSync } from 'node:fs'
import { expect, expectTypeOf, it } from 'vitest'
import {
  ErrorCode, RUN_TRANSITIONS, type Api, type ApiV2, type ApiV3, type ArchivedContactMin, type ChatSummary, type ContextPack,
  type Engine, type EndpointHealth, type Failure, type Provider, type IpcResult, type RunEvent, type Snapshot, type WorkspaceView, type YxinError,
} from '@shared/contracts'
import { request } from '@main/ipc/requests'
import { createStubServices } from '@main/ipc/services'
import { getYxinClient } from '@renderer/lib/yxin-client'

const read = (file: string) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n')
const spec = read('docs/phase0/contracts.md')

it('preserves v1.1 declarations except explicitly extended unions and the full executable DDL', () => {
  const source = ['domain', 'ipc', 'events'].map(name => read(`src/shared/contracts/${name}.ts`)).join('\n')
  const blocks = [...spec.matchAll(/```ts\n([\s\S]*?)```/g)]
  expect(blocks).toHaveLength(3)
  for (const [, block] of blocks) {
    const declarations = block?.trim().split(/\n(?=(?:export )?(?:type|enum) )/) ?? []
    expect(declarations.length).toBeGreaterThan(0)
    for (const declaration of declarations) {
      if (declaration.startsWith('export enum ErrorCode')) {
        // The original members and values must remain the exact prefix.
        expect(source).toContain(declaration.slice(0, -2) + ',')
      } else if (!/^export type (Engine|Provider|EndpointHealth|Failure|RunEvent)\b/.test(declaration)) {
        expect(source).toContain(declaration)
      }
    }
  }
  expect(read('src/main/storage/schema/001_initial.sql')).toBe(spec.match(/```sql\n([\s\S]*?)```/)?.[1])
  expect(Object.keys(ErrorCode)).toHaveLength(37)
  expect(ErrorCode.OUTPUT_TRUNCATED).toBe('OUTPUT_TRUNCATED')
  // Check the five widened types against their v1 shapes, including the
  // original discriminants and optional fields on failures and chat events.
  expectTypeOf<Engine>().toEqualTypeOf<'codex' | 'antigravity' | 'claude-code'>()
  expectTypeOf<Provider>().toEqualTypeOf<Engine | 'gemini-cli' | 'api'>()
  expectTypeOf<{
    endpointId: string; configRev: number; checkedAt: number | null; version: string | null
    cli: 'unknown' | 'missing' | 'present' | 'unsupported'; auth: 'unknown' | 'required' | 'verified'
    protocol: 'unknown' | 'ok' | 'failed'; capabilities: ('stream' | 'cancel' | 'resume' | 'read' | 'write')[]
  }>().toExtend<EndpointHealth>()
  expectTypeOf<{ ok: false; error: {
    code: Exclude<ErrorCode, ErrorCode.ROLLBACK_CONFLICT>; message: string; retryable: boolean
    currentRev?: number; runId?: string; generation?: number; heldMode?: 'read' | 'write'
  } }>().toExtend<Failure>()
  expectTypeOf<{
    v: 1; chatId: string; at: number; eventSeq: number; runId: null; generation: null; sourceSeq: null
    kind: 'chat.changed'; payload: { reason: 'accepted' | 'members' | 'settings' | 'read'; rev: number }
  }>().toExtend<RunEvent>()
  expectTypeOf<RunEvent['kind']>().toEqualTypeOf<'chat.changed' | 'run.state' | 'reply.delta' | 'run.finished'>()
})

it('requires reconciliation after an unverified stop and keeps final states irreversible', () => {
  expect(Object.keys(RUN_TRANSITIONS)).toHaveLength(9)
  expect(RUN_TRANSITIONS.stop_unverified).toEqual(['reconciling'])
  expect(RUN_TRANSITIONS.reconciling).not.toContain('starting')
  for (const state of ['succeeded', 'failed', 'cancelled'] as const) {
    expect(RUN_TRANSITIONS[state]).toEqual([])
  }
})

it('keeps private fields out of the projections and callbacks', () => {
  expectTypeOf<Window['yxin']>().toEqualTypeOf<ApiV3>()
  expectTypeOf<ApiV2>().toExtend<Api>()
  expectTypeOf<Api['snapshot']>().returns.resolves.toEqualTypeOf<IpcResult<Snapshot>>()
  expectTypeOf<Parameters<Api['subscribeChats']>[0]>().toEqualTypeOf<() => void>()
  expectTypeOf<keyof WorkspaceView>().toEqualTypeOf<'id' | 'displayPath' | 'bindingRev' | 'lockState'>()
  expectTypeOf<keyof ArchivedContactMin>().toEqualTypeOf<'id' | 'displayName' | 'avatarAssetId' | 'archivedAt'>()
  expectTypeOf<Snapshot['contacts'][number]>().not.toHaveProperty('memory')
  expectTypeOf<ChatSummary['lockState']>().toEqualTypeOf<WorkspaceView['lockState'] | null>()
  expectTypeOf<RunEvent['v']>().toEqualTypeOf<1>()
  expectTypeOf<ContextPack['policy']['tools']>().toEqualTypeOf<'deny'>()
  expectTypeOf<YxinError['code']>().toEqualTypeOf<ErrorCode>()
})

it('accepts both unmodified v1.1 handoff inputs', () => {
  const block = spec.match(/### 6\.2[^]*?```json\n([^]*?)```/)?.[1]
  if (!block) throw new Error('Missing handoff fixture')
  const fixture: { send: unknown[] } = JSON.parse(block)
  expect(fixture.send.map(input => request.send.parse(input))).toEqual(fixture.send)
})

it('uses only the injected client outside Electron', () => {
  const client = createStubServices()
  expect(getYxinClient(client)).toBe(client)
  expect(() => getYxinClient()).toThrow()
})

it('retains the Phase 0 palette and the traffic-light-safe shell geometry', () => {
  const tokens = read('src/renderer/src/styles/tokens.css')
  const palette = read('docs/phase0/ui-spec.md').match(/```css\n([\s\S]*?)```/)?.[1]
  const colors = palette?.match(/--wx-[\w-]+:[^;]+;/g) ?? []
  expect(colors.length).toBeGreaterThan(45)
  for (const color of colors) expect(tokens).toContain(color)
  for (const token of ['rail-width: 64px', 'list-width: 240px', 'header-height: 52px', 'composer-radius: 10px']) {
    expect(tokens).toContain('--wx-' + token)
  }
})
