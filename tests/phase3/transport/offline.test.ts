import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { connect } from 'node:net'
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { API_PRESETS, SKIP_METADATA_MESSAGE } from '@shared/contracts'
import { probeMetadata, streamChat, validateBase, type Target } from '@main/api-transport'
import { publicAddress } from '@main/api-transport/network'

const net = vi.hoisted(() => ({ lookup: vi.fn(), tls: vi.fn() }))
vi.mock('node:dns/promises', () => ({ lookup: net.lookup }))
vi.mock('node:tls', () => ({ connect: net.tls }))
const servers: ReturnType<typeof createServer>[] = []
const signal = () => new AbortController().signal
const input = [{ role: 'system', text: 'read' }, { role: 'user', text: 'hello' }] as const
const key = randomUUID()
const cloud: Target = { ...API_PRESETS.openai, apiPreset: 'openai', access: 'https-key',
  label: 'local-test', model: 'demo', resolveKey: async () => key }
const ip = '93.184.216.34'
async function server(handler: (req: IncomingMessage, res: ServerResponse, body: string) => void) {
  const requests: IncomingMessage[] = []
  const srv = createServer(async (req, res) => {
    requests.push(req)
    let body = ''
    for await (const chunk of req) body += chunk
    handler(req, res, body)
  })
  servers.push(srv)
  await new Promise<void>(resolve => srv.listen(0, '127.0.0.1', resolve))
  const { port } = srv.address() as { port: number }
  net.lookup.mockResolvedValue([{ address: ip, family: 4 }])
  net.tls.mockImplementation(({ signal }) => {
    const socket = connect({ host: '127.0.0.1', port, signal })
    socket.once('connect', () => {
      Object.defineProperties(socket, { remoteAddress: { value: ip }, authorized: { value: true }, remotePort: { value: 443 } })
      socket.emit('secureConnect')
    })
    return socket
  })
  const local: Target = { label: 'local', access: 'loopback-none', apiBase: 'http://localhost:' + port + '/v1',
    apiProtocol: 'openai-compatible', apiPreset: 'ollama', model: 'demo' }
  return { local, requests }
}
afterEach(() => {
  for (const srv of servers.splice(0)) { srv.closeAllConnections(); srv.close() }
  vi.useRealTimers()
  vi.resetAllMocks()
})

it.each(['file:///a','http://api.openai.com','https://127.1','https://169.254.169.254','https://host',
  'https://example.local','https://a.test','https://a.internal','https://u:p@a.com','https://a.com?token=x',
  'https://a.com/#','https://a.com/%2F','https://a.com/./x','https://a.com/../x','https://a.com\\x',
  'https://a.com:99999','https://a.com//v1','https://[::1]'])('rejects static address %s', apiBase => {
  expect(validateBase({ ...cloud, apiPreset: 'custom', apiBase }).ok).toBe(false)
  expect(net.lookup).not.toHaveBeenCalled()
})
it.each(['::1','::ffff:127.0.0.1','::ffff:8.8.8.8','fc00::1','fe80::1','2002::1','2001:db8::1','64:ff9b::1',
  '2001::1','224.3.2.1','0.0.0.0','10.1.2.3','169.254.169.254','100.100.100.200','192.168.1.1','168.63.129.16'])
('blocks mixed DNS with %s before opening a socket', async address => {
  expect(publicAddress(address)).toBe(false)
  await server(() => { throw Error() })
  net.lookup.mockResolvedValue([{ address: ip, family: 4 }, { address, family: address.includes(':') ? 6 : 4 }])
  expect(await probeMetadata(cloud, signal())).toMatchObject({ error: { code: 'INVALID_URL' } })
  expect(net.tls).not.toHaveBeenCalled()
})
it('checks TLS, pinned address and cancellation before key lookup', async () => {
  const { requests } = await server(() => { throw Error() })
  const resolveKey = vi.fn(async () => key)
  net.lookup.mockResolvedValue([{ address: '2606:4700:4700::1111', family: 6 }])
  expect(await probeMetadata({ ...cloud, resolveKey }, signal())).toMatchObject({ error: { code: 'INVALID_URL' } })
  net.tls.mockImplementationOnce(() => { throw Error(key) })
  expect(await probeMetadata({ ...cloud, resolveKey }, signal())).toMatchObject({ error: { code: 'NETWORK_ERROR' } })
  await probeMetadata({ ...cloud, resolveKey }, AbortSignal.abort())
  expect(resolveKey).not.toHaveBeenCalled()
  expect(requests).toHaveLength(0)
})
it.each([404,405,501])('skips unsupported %i once, no prompt, auth or POST', async code => {
  const { requests, local } = await server((_,res) => res.writeHead(code).end(key))
  const resolveKey = vi.fn()
  expect(await probeMetadata({ ...local, resolveKey }, signal())).toMatchObject({
    data: { status: 'skipped_unsupported', message: SKIP_METADATA_MESSAGE } })
  expect(requests.map(r => [r.method, r.url, r.headers.authorization])).toEqual([['GET','/api/tags',undefined]])
  expect(resolveKey).not.toHaveBeenCalled()
})
it.each(['openai-compatible','anthropic','gemini'] as const)('metadata shape and auth for %s', async apiProtocol => {
  const { requests } = await server((_,res) => res.end(apiProtocol === 'gemini' ? '{"models":[{"name":"m"}]}' : '{"data":[{"id":"m"}]}'))
  const target: Target = { ...cloud, apiPreset: 'custom', apiProtocol }
  expect(await probeMetadata(target, signal())).toMatchObject({ data: { status: 'metadata_ok' } })
  expect(requests).toHaveLength(1)
  expect(requests[0]?.url).toBe('/v1/models')
  expect(requests[0]?.headers[apiProtocol === 'gemini' ? 'x-goog-api-key' : apiProtocol === 'anthropic' ? 'x-api-key' : 'authorization']).toContain(key)
  expect(net.tls).toHaveBeenCalledWith(expect.objectContaining({ host: ip, servername: 'api.openai.com', rejectUnauthorized: true }))
})
it('refuses redirects including same-origin', async () => {
  const second = await server((_,res) => res.end())
  const first = await server((_,res) => res.writeHead(307,{ Location: second.local.apiBase }).end(key))
  expect(await probeMetadata(cloud, signal())).toMatchObject({ error: { code: 'INVALID_URL' } })
  expect(first.requests).toHaveLength(1)
  expect(second.requests).toHaveLength(0)
})
const data = (row: unknown) => 'data: ' + JSON.stringify(row) + '\r\n\r\n'
const delta = (content: string, finish_reason: string | null = null) => data({ choices: [{ delta: { content }, finish_reason }] })
const end = delta('', 'stop') + data({ choices: [], usage: {} }) + 'data: [DONE]\n\n'
function sse(res: ServerResponse, raw: string) {
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const buf = Buffer.from(raw)
  const cut = buf.indexOf('你') + 1
  res.write(buf.subarray(0,cut))
  setImmediate(() => res.end(buf.subarray(cut)))
}
it.each(['openai','deepseek','openrouter','google-gemini','custom','ollama'] as const)('streams %s with ordered writes', async preset => {
  let posted, busy = false
  const { requests, local } = await server((_,res,body) => {
    posted = JSON.parse(body)
    sse(res, ':ping\r\n\r\n' + delta('你').replace('{"choices"', '{\rdata: "choices"') + delta('好') + end)
  })
  const target = preset === 'ollama' ? local : { ...cloud, apiPreset: preset, ...API_PRESETS[preset],
    model: 'vendor/model', ...(preset === 'custom' && { apiBase: 'https://api.siliconflow.cn/v1/' }) }
  const output: string[] = []
  expect(await streamChat(target, input, signal(), async text => {
    expect(busy).toBe(false)
    busy = true
    await Promise.resolve()
    output.push(text)
    busy = false
  })).toEqual({ ok: true, data: undefined })
  expect(output).toEqual(['你','好'])
  expect(requests[0]?.url).toBe(new URL(target.apiBase).pathname.replace(/\/$/,'')+'/chat/completions')
  expect(posted).toEqual({ stream: true, model: target.model, messages: [{role:'system',content:'read'},{role:'user',content:'hello'}] })
})
it.each(['anthropic','gemini'] as const)('streams native %s', async apiProtocol => {
  const anthropic = apiProtocol === 'anthropic'
  const frames = anthropic ? [{type:'message_start'}, {type:'ping'},
    {type:'content_block_start', index:0, content_block:{type:'text'}},
    {type:'content_block_delta', index:0, delta:{type:'text_delta', text:'你好'}},
    {type:'content_block_stop', index:0},{type:'message_delta', delta:{stop_reason:'end_turn'}},{type:'message_stop'}] :
    [{ candidates:[{ content:{parts:[{thought:true,text:key},{text:'你好'}]},finishReason:'STOP'}] }]
  const { requests } = await server((_,res) => sse(res, frames.map(data).join('')))
  const output: string[] = []
  expect((await streamChat({ ...cloud, apiProtocol, apiPreset:'custom' }, input, signal(), async text => { output.push(text) })).ok).toBe(true)
  expect(output.join('')).toBe('你好')
  expect(requests[0]?.url).toBe(anthropic ? '/v1/messages' : '/v1/models/demo:streamGenerateContent?alt=sse')
})
it.each([[401,'AUTH_REQUIRED'],[403,'AUTH_REQUIRED'],[404,'MODEL_NOT_FOUND'],[429,'RATE_LIMITED'],[503,'NETWORK_ERROR'],[402,'QUOTA_EXHAUSTED']] as const)
('maps status %i safely', async (code,expected) => {
  const { local } = await server((_,res) => res.writeHead(code).end(key))
  const result = await streamChat(local,input,signal(),async () => {})
  expect(result).toMatchObject({ error:{code:expected} })
  expect(JSON.stringify(result)).not.toContain(key)
})
it.each([delta('x'), delta('x')+end+'data: ', delta('x','length')+end, data({choices:[{delta:{tool_calls:[]}}]})+end,
  delta(key.slice(0,8))+delta(key.slice(8))+end, delta('s')+delta('k-abcdefghi')+end, 'data: {bad}\n\n', 'x'.repeat(1048577)])
('fails closed on invalid frame %#', async raw => {
  await server((_,res) => sse(res,raw))
  const output: string[] = []
  expect(await streamChat(cloud,input,signal(),async text => { output.push(text) })).toMatchObject({error:{code:'PROTOCOL_ERROR'}})
  expect(output.join('')).not.toContain(key.slice(0,8))
})
it('rejects metadata larger than 1 MiB', async () => {
  const { local } = await server((_,res) => res.end(' '.repeat(1048576)+'{"models":[]}'))
  expect(await probeMetadata(local,signal())).toMatchObject({error:{code:'PROTOCOL_ERROR'}})
})
it('cancels mid-stream without emitting queued deltas', async () => {
  const { local } = await server((_,res) => sse(res, delta('你')+delta('late')+end))
  const controller = new AbortController()
  const write = vi.fn(async () => controller.abort())
  expect(await streamChat(local,input,controller.signal,write)).toMatchObject({error:{code:'STALE_GENERATION'}})
  expect(write).toHaveBeenCalledTimes(1)
})
it('times out even before response headers', async () => {
  const { local } = await server(() => {})
  vi.useFakeTimers({ toFake:['setTimeout','clearTimeout'] })
  const job = probeMetadata(local,signal())
  await vi.advanceTimersByTimeAsync(10001)
  vi.useRealTimers()
  expect(await job).toMatchObject({error:{code:'PROBE_TIMEOUT'}})
})
it.each(['anthropic','gemini','openai-compatible'] as const)('cancels %s before sending a late key', async apiProtocol => {
  const { requests } = await server((_,res) => res.end())
  const c = new AbortController()
  const target = { ...cloud, apiPreset:'custom' as const, apiProtocol,
    resolveKey:async () => { c.abort(); return key } }
  expect(await streamChat(target,input,c.signal,async () => {})).toMatchObject({error:{code:'STALE_GENERATION'}})
  expect(requests).toHaveLength(0)
})
it.each(['anthropic','gemini','openai-compatible'] as const)('maps %s structured quota errors before generic status', async apiProtocol => {
  await server((_,res) => res.writeHead(429).end(JSON.stringify({error:{code:'insufficient_quota',message:key}})))
  const target: Target = { ...cloud,apiPreset:'custom',apiProtocol }
  const result = await streamChat(target,input,signal(),async () => {})
  expect(result).toMatchObject({error:{code:'QUOTA_EXHAUSTED'}})
  expect(JSON.stringify(result)).not.toContain(key)
})
it('rejects incomplete or tool-based native streams', async () => {
  const frames = [{type:'message_start'},{type:'content_block_start',index:0,content_block:{type:'tool_use'}}]
  const { requests } = await server((_,res) => sse(res,requests.length===1 ? frames.map(data).join('') :
    data({ candidates:[{ content:{parts:[{functionCall:{}}]},finishReason:'STOP'}] })))
  for (const apiProtocol of ['anthropic','gemini'] as const) {
    const write=vi.fn()
    expect(await streamChat({...cloud,apiPreset:'custom',apiProtocol},input,signal(),write))
      .toMatchObject({error:{code:'PROTOCOL_ERROR'}})
    expect(write).not.toHaveBeenCalled()
  }
})
it('maps a DNS failure and never resolves a key',async () => {
  await server((_,res) => res.end())
  net.lookup.mockRejectedValue(Error(key))
  const resolveKey=vi.fn()
  expect(await probeMetadata({...cloud,resolveKey},signal())).toMatchObject({error:{code:'NETWORK_ERROR'}})
  expect(resolveKey).not.toHaveBeenCalled()
})
it('pins a new answer per request and refuses DNS rebinding',async () => {
  const {requests} = await server((_,res) => res.end('{"data":[]}'))
  expect((await probeMetadata(cloud,signal())).ok).toBe(true)
  net.lookup.mockResolvedValue([{address:'127.0.0.1',family:4}])
  expect(await probeMetadata(cloud,signal())).toMatchObject({error:{code:'INVALID_URL'}})
  expect(requests).toHaveLength(1)
})
it('recognizes explicit metadata unsupported without retrying',async () => {
  const {requests,local} = await server((_,res) => res.end('{"error":{"status":"UNIMPLEMENTED"}}'))
  expect(await probeMetadata(local,signal())).toMatchObject({data:{status:'skipped_unsupported'}})
  expect(requests.map(r => r.method)).toEqual(['GET'])
})

it.each(['task-list', 'task-management', 'mask-size', 'Authorization: Bearer <token>', 'api_key=<example>'])(
  'preserves harmless text split across frames: %s', async text => {
    await server((_, res) => sse(res, [...text].map(c => delta(c)).join('') + end))
    let visible = ''
    expect(await streamChat(cloud,input,signal(), async part => { visible += part })).toMatchObject({ ok: true })
    expect(visible).toBe(text)
  })

it.each(['sk-abcdefghijk', 'Authorization: Bearer abcdefghijkl', 'api_key=abcdefghijk', key])(
  'holds sensitive spans before exposing the first fragment, case %#', async text => {
    await server((_, res) => sse(res, [...text].map(c => delta(c)).join('') + end))
    let visible = ''
    expect(await streamChat(cloud,input,signal(), async part => { visible += part }))
      .toMatchObject({error:{code:'PROTOCOL_ERROR'}})
    expect(visible).not.toContain(text === key ? key.slice(0,4) : 'abcd')
  })

it.each(['openai-compatible','anthropic','gemini'] as const)('distinguishes %s output limits from broken streams', async apiProtocol => {
  const raw = apiProtocol === 'openai-compatible' ? delta('文本','length') + 'data: [DONE]\n\n'
    : apiProtocol === 'gemini' ? data({candidates:[{content:{parts:[{text:'文本'}]},finishReason:'MAX_TOKENS'}]})
    : [{type:'message_start'}, {type:'content_block_start',index:0, content_block:{type:'text',text:'文本'}},
       {type:'content_block_stop',index:0}, {type:'message_delta',delta:{stop_reason:'max_tokens'}},
       {type:'message_stop'}].map(data).join('')
  await server((_,res) => sse(res,raw))
  let visible = ''
  expect(await streamChat({...cloud,apiPreset:'custom',apiProtocol},input,signal(),async t=>{visible+=t}))
    .toMatchObject({error:{code:'OUTPUT_TRUNCATED'}})
  expect(visible).toBe('文本')
})
