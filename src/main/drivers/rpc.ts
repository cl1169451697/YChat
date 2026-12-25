import { DriverError, driverError } from './errors'
import { JsonLineTransport, object, type Frame, type Pipes } from './transport'

type Pending = { method: string; resolve: (result: Frame) => void; reject: (error: DriverError) => void }

// Framing, correlation and flow control are shared. Each protocol supplies its
// own envelope, validation and request handling.
export class Rpc {
  private next = 1
  private readonly pending = new Map<number, Pending>()
  readonly transport: JsonLineTransport

  constructor(pipes: Pipes, private readonly encode: (body: Frame) => Frame,
              validate: (frame: Frame) => boolean, handle: (frame: Frame) => void | Promise<void>,
              fail: (error: DriverError) => void, maxFrameBytes?: number, stream = false) {
    this.transport = new JsonLineTransport(pipes, frame => {
      if (!validate(frame)) throw new DriverError('PROTOCOL_ERROR')
      if (stream || typeof frame.method === 'string') return handle(frame)
      if (typeof frame.id !== 'number' || ('error' in frame) === ('result' in frame))
        throw new DriverError('PROTOCOL_ERROR')
      const request = this.pending.get(frame.id)
      if (!request) return // already resolved or obsolete
      const result = 'result' in frame ? object(frame.result) : null
      this.pending.delete(frame.id)
      if (result) request.resolve(result)
      else {
        const error = driverError(frame.error)
        const code = (frame.error as Frame | null)?.code
        if (['turn/start', 'session/prompt'].includes(request.method) &&
          (code === 401 || code === 429 || code === -32000 && error.status === 'AUTH_REQUIRED'))
          error.rejectedBeforeExecution = true
        request.reject(error)
      }
    }, error => { this.end(error); fail(error) }, maxFrameBytes)
  }

  end(error = new DriverError('RUN_FAILED')) {
    for (const { reject } of this.pending.values()) reject(error)
    this.pending.clear()
  }

  write(frame: Frame) { return this.transport.send(this.encode(frame)) }

  preview(method: string, params: Frame) { return { id: this.next, method, params } }

  request(method: string, params: Frame): Promise<Frame> {
    const id = this.next++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { method, resolve, reject })
      void this.write({ id, method, params }).catch(error => {
        this.pending.delete(id)
        reject(driverError(error))
      })
    })
  }

  deny(id: unknown) {
    return this.write({ id, error: { code: -32601, message: 'Operation disabled' } })
  }
}
