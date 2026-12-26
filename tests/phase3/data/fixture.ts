import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach } from 'vitest'
import { API_PRESETS, type DeleteReview, type EndpointHealth, type Result, type Scan } from '@shared/contracts'
import { createApiEndpoints, type ApiPorts } from '@main/api-endpoints'
import { ContactService } from '@main/contacts'
import { createHistory } from '@main/conversations'
import { CredentialVault } from '@main/credentials'
import { cliViews, createOnboarding, type DetectCli } from '@main/onboarding'
import { AvatarStore, YxinData, type StoreOptions } from '@main/storage'

export function ok<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error.code)
  return result.data
}
export const key = () => randomBytes(32).toString('hex')
export const cloud = (secret = key()) => ({ ...API_PRESETS.openai, apiPreset: 'openai',
  access: 'https-key', label: 'Cloud', model: 'offline', secret: { op: 'replace', key: secret } } as const)
export const local = { ...API_PRESETS.ollama, apiPreset: 'ollama', access: 'loopback-none',
  label: 'Local', model: 'offline', secret: { op: 'none' } } as const
export const deletion = ({ endpointId, reviewId, rev, disposition }: DeleteReview) =>
  ({ endpointId, reviewId, expectedRev: rev, disposition })

const roots = new Map<YxinData, string>()
afterEach(async () => {
  for (const [data, root] of roots) {
    await data.close()
    rmSync(root, { recursive: true, force: true })
  }
  roots.clear()
})

export function setup(options: StoreOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), 'track-a-'))
  const time = { now: 1_000_000 }
  const data = new YxinData(root, { now: () => time.now, ...options })
  roots.set(data, root)
  const { store: s, documents: docs, endpoints: cli } = data
  const fake = new Map<string, string>()
  const encryption = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (text: string) => {
      const bytes = randomBytes(48)
      fake.set(bytes.toString('hex'), text)
      return bytes
    },
    decryptStringAsync: async (bytes: Buffer) => ({ result: fake.get(bytes.toString('hex'))!, shouldReEncrypt: false }),
  }
  const vault = new CredentialVault(s, encryption, () => true)
  const ready = (): Scan => ({ status: 'done', items: cliViews(s).reverse().map((e): EndpointHealth => ({
    endpointId: e.id, configRev: e.configRev, checkedAt: s.now(), cli: 'present',
    auth: 'verified', protocol: 'ok', capabilities: ['read'], version: '1',
  })) })
  function window(detect: DetectCli = async () => ({ ok: true, data: ready() })) {
    const controller = new AbortController()
    const ports: ApiPorts = { localUser: s.localUser, live: () => true, epoch: () => 1,
      signal: controller.signal, gesture: () => true, cliFresh: () => true,
      confirmDelete: async () => true, validateBase: () => ({ ok: true, data: undefined }),
      probeMetadata: async () => ({ ok: true, data: { status: 'metadata_ok', checkedAt: 1, latencyMs: 1 } }) }
    const onboarding = createOnboarding(s, docs, ports, detect)
    const endpoints = createApiEndpoints(s, cli, vault, ports)
    const contacts = new ContactService(s, docs, new AvatarStore(s), true)
    const apply = contacts.applyV3(ports, endpoints.list, async () => true)
    const contact = async (endpointId: string, sortKey = 1) => ok(await apply({ op: 'create', expectedRev: 0, value: {
      displayName: '联系人' + sortKey, endpointId, sortKey, groupId: null, avatarAssetId: null,
      initialMemory: '记忆' + sortKey, instructions: '人设' + sortKey,
    } }))
    const grants = new Set<string>()
    const historyPorts = { ...ports, epoch: () => ports.epoch(), live: () => ports.live(),
      state: onboarding.state, list: endpoints.list, visible: (_id: string) => true,
      selectChat: (_id: string) => grants.clear(), grantAvatar: (id: string) => grants.add(id) }
    const history = createHistory(s, docs, cli, historyPorts)
    return { ...onboarding, ...endpoints, ...history, ports, controller, contact, apply, historyPorts, grants }
  }
  function project(count = 0) {
    const chatId = randomUUID(), workspace = randomUUID()
    const ids = Array.from({ length: count }, () => randomUUID())
    s.tx(() => {
      s.run("INSERT INTO workspaces(id,canonical_path,display_path,physical_key,grant_ref) VALUES(?,'private','project',?,?)",
        workspace, workspace, workspace)
      s.run("INSERT INTO conversations(id,kind,title,workspace_id,next_msg_seq) VALUES(?,'project','Project',?,?)",
        chatId, workspace, count + 1)
      const insert = s.db.prepare(`INSERT INTO messages(id,chat_id,msg_seq,client_msg_id,request_hash,author_name,created_at,state)
        VALUES(?,?,?,?,'digest','我',1,'complete')`)
      const part = s.db.prepare("INSERT INTO message_parts(message_id,pos,kind,text) VALUES(?,0,'text',?)")
      const scope = s.db.prepare('INSERT INTO message_scope VALUES(?,1,1,1,0)')
      ids.forEach((id, i) => {
        insert.run(id, chatId, i + 1, id)
        part.run(id, String(i + 1))
        scope.run(id)
      })
    })
    function quote(seq: number, target: number) {
      s.run(`INSERT INTO quote_snapshots VALUES(?,?,?,?,1,NULL,'我',?,1,NULL)`,
        ids[seq - 1]!, chatId, ids[target - 1]!, target, JSON.stringify([{ kind: 'text', text: String(target) }]))
    }
    return { chatId, ids, quote }
  }
  return { data, s, docs, vault, time, window, ready, encryption, project, ...window() }
}
