import { Duplex } from 'node:stream'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { Client } from 'pg'
import { serialize } from 'pg-protocol/dist/serializer'

// In-memory protocol counterexample only: not an HTTP exploit, real PostgreSQL
// behavior, or evidence of production safety.
const LIMIT = 65536
const DEADLINE = 3000

type Outcome = { ok: true } | { ok: false; error: unknown }

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

function observed<T>(promise: Promise<T>): Promise<Outcome> {
  return promise.then<Outcome, Outcome>(
    () => ({ ok: true }),
    (error: unknown) => ({ ok: false, error }),
  )
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('diagnostic assertion failed')
}

function frame(type: number, payload: Buffer): Buffer {
  const result = Buffer.alloc(5 + payload.length)
  result[0] = type
  result.writeUInt32BE(payload.length + 4, 1)
  payload.copy(result, 5)
  return result
}

type ParseShape = { name: string; sql: string; types: number[]; trailing: number }
function decodeParse(bytes: Buffer): ParseShape {
  check(bytes.length >= 7 && bytes[0] === 0x50 && bytes.readUInt32BE(1) === bytes.length - 1)
  let offset = 5
  const cstring = (): string => {
    const end = bytes.indexOf(0, offset)
    check(end >= offset)
    const value = bytes.toString('utf8', offset, end)
    offset = end + 1
    return value
  }
  const name = cstring(), sql = cstring()
  check(offset + 2 <= bytes.length)
  const count = bytes.readUInt16BE(offset)
  offset += 2
  check(count <= Math.floor((bytes.length - offset) / 4))
  const types: number[] = []
  for (let i = 0; i < count; i++) {types.push(bytes.readUInt32BE(offset)); offset += 4}
  return {name, sql, types, trailing: bytes.length - offset}
}
function expectedShape(shape: ParseShape): boolean {
  return shape.name === '' && shape.sql === 'SELECT $1' && shape.types.length === 0 && shape.trailing === 0
}

class SyntheticStream extends Duplex {
  readonly firstParse = deferred<Buffer>()
  private pending: Buffer = Buffer.alloc(0)
  private startup = true
  private captured = false
  private scheduled: ReturnType<typeof setImmediate> | undefined

  constructor() {
    super({ autoDestroy: true })
  }

  connect(): this {
    this.scheduled = setImmediate(() => {
      this.scheduled = undefined
      if (!this.destroyed) this.emit('connect')
    })
    return this
  }

  setNoDelay(): this { return this }
  setKeepAlive(): this { return this }
  _read(): void {}

  _write(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    try {
      check(Buffer.isBuffer(chunk))
      check(chunk.length <= LIMIT - this.pending.length)
      this.pending = Buffer.concat([this.pending, chunk])
      while (true) {
        const header = this.startup ? 4 : 5
        if (this.pending.length < header) break
        const length = this.pending.readUInt32BE(this.startup ? 0 : 1)
        check(length >= (this.startup ? 8 : 4))
        const total = length + (this.startup ? 0 : 1)
        check(total <= LIMIT)
        if (this.pending.length < total) break
        const packet = this.pending.subarray(0, total)
        this.pending = this.pending.subarray(total)
        if (this.startup) {
          this.startup = false
          const auth = frame(0x52, Buffer.alloc(4))
          const key = Buffer.alloc(8)
          key.writeInt32BE(1, 0)
          key.writeInt32BE(2, 4)
          this.push(Buffer.concat([auth, frame(0x4b, key), frame(0x5a, Buffer.from('I'))]))
        } else if (packet[0] === 0x50 && !this.captured) {
          this.captured = true
          this.firstParse.resolve(Buffer.from(packet))
        }
      }
      callback()
    } catch {
      callback(new Error('synthetic stream failure'))
    }
  }

  _final(callback: (error?: Error | null) => void): void {
    this.push(null)
    callback()
  }

  _destroy(error: Error | null, callback: (error: Error | null) => void): void {
    if (this.scheduled !== undefined) clearImmediate(this.scheduled)
    this.scheduled = undefined
    callback(error)
  }
}

for (const reentrant of [false, true] as const) test(reentrant ? 'reentrant client Parse counterexample' : 'nonreentrant client Parse control', { timeout: 30000, concurrency: false }, async (t) => {
  const fatal = deferred<void>()
  let failed = false
  let cleaning = false
  let cleanupErrorEvents = 0
  const fail = (): void => {
    if (cleaning) {cleanupErrorEvents++; return}
    failed = true
    fatal.resolve()
  }
  async function bounded<T>(promise: Promise<T>, cleanup = false): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('deadline')), DEADLINE)
    })
    try {
      if (cleanup) return await Promise.race([promise, deadline])
      const failure = fatal.promise.then((): never => { throw new Error('diagnostic failure') })
      return await Promise.race([promise, deadline, failure])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  const streams = [new SyntheticStream(), new SyntheticStream(), new SyntheticStream()]
  const closed = streams.map((stream) => {
    const d = deferred<void>()
    stream.once('close', () => d.resolve())
    stream.on('error', fail)
    return d.promise
  })
  const clients: Client[] = []
  const nested: { result?: Promise<Outcome> } = {}
  const controlPending: { result?: Promise<Outcome> } = {}
  let standaloneClientMatches = false
  let moduleIdentity = false
  let boundaryMatches = false
  let payloadValid = false
  let anomalyObserved = false
  let nestedRejected = false
  let controlRejected = false
  let closeEventsObserved = false
  let controlSettled = false
  let baselineLength = 0
  let parseLength = 0
  let sentinelObserved = false
  let completeParse = false
  let differs = false
  let restored = false
  let closedAll = false
  let nestedSettled = false

  try {
    const rootRequire = createRequire(import.meta.url)
    const pgRequire = createRequire(rootRequire.resolve('pg/lib/connection'))
    const pgProtocol = pgRequire('pg-protocol') as {serialize: typeof serialize}
    moduleIdentity = pgProtocol.serialize === serialize
    check(moduleIdentity)
    const baseline = Buffer.from(serialize.parse({ text: 'SELECT $1' }))
    baselineLength = baseline.length
    check(expectedShape(decodeParse(baseline)))
    const makeClient = (stream: SyntheticStream): Client => {
      const client = new Client({
        stream: () => stream, ssl: false,
        host: 'synthetic.invalid', port: 5432,
        user: 'synthetic', database: 'synthetic', password: 'synthetic',
        application_name: 'synthetic', fallback_application_name: 'synthetic',
        options: 'synthetic', statement_timeout: false, lock_timeout: 0,
        idle_in_transaction_session_timeout: 0, query_timeout: 0,
        pipeline: false, connectionTimeoutMillis: DEADLINE,
      })
      clients.push(client)
      client.on('error', fail)
      client.connection.on('error', fail)
      return client
    }
    const outer = makeClient(streams[0])
    const inner = makeClient(streams[1])
    const control = makeClient(streams[2])
    await bounded(outer.connect())
    await bounded(inner.connect())
    await bounded(control.connect())
    controlPending.result = observed(control.query({text: 'SELECT $1', values: ['inner']}))
    const standaloneParse = await bounded(streams[2].firstParse.promise)
    standaloneClientMatches = standaloneParse.equals(baseline)
    check(standaloneClientMatches)

    // Test-only hook: clone bytes just before the real Connection forwards them.
    const connection = inner.connection as unknown as {_send: (bytes: Buffer) => boolean}
    const originalSend = connection._send
    let boundaryParse: Buffer | undefined
    connection._send = function(bytes: Buffer): boolean {
      if (bytes[0] === 0x50 && boundaryParse === undefined) boundaryParse = Buffer.from(bytes)
      return originalSend.call(inner.connection, bytes)
    }
    const sentinel = new Error('synthetic sentinel')
    if (!reentrant) nested.result = observed(inner.query({ text: 'SELECT $1', values: ['inner'] }))
    const value = {
      toPostgres(): never {
        if (reentrant) nested.result = observed(inner.query({ text: 'SELECT $1', values: ['inner'] }))
        throw sentinel
      },
    }
    const outerResult = observed(outer.query({ text: 'SELECT $1', values: [value] }))
    const result = await bounded(outerResult)
    sentinelObserved = !result.ok && result.error === sentinel
    check(sentinelObserved)
    check(nested.result !== undefined)
    const captured = await bounded(streams[1].firstParse.promise)
    parseLength = captured.length
    completeParse = captured.length >= 5 && captured[0] === 0x50 &&
      captured.readUInt32BE(1) === captured.length - 1
    differs = !captured.equals(baseline)
    boundaryMatches = boundaryParse !== undefined && boundaryParse.equals(captured)
    const shape = decodeParse(captured)
    payloadValid = expectedShape(shape)
    anomalyObserved = shape.name === '' && shape.sql === '' && shape.types.length === 1 && shape.trailing > 0
    check(completeParse && boundaryMatches && differs === reentrant && payloadValid !== reentrant)
    if (reentrant) check(anomalyObserved)
    restored = Buffer.from(serialize.parse({ text: 'SELECT $1' })).equals(baseline)
    check(restored)
  } catch {
    failed = true
  } finally {
    cleaning = true
    const endings = clients.map((client) => {
      try {
        return client.end().then(() => true, () => false)
      } catch {
        return Promise.resolve(false)
      }
    })
    for (const stream of streams) stream.destroy()
    try {
      const ended = await bounded(Promise.all(endings), true)
      if (ended.some((ok) => !ok)) failed = true
      await bounded(Promise.all(closed), true)
      closedAll = streams.every((stream) => stream.destroyed)
      if (!closedAll) failed = true
      if (nested.result !== undefined) {
        const result = await bounded(nested.result, true)
        nestedSettled = true
        nestedRejected = !result.ok
      }
      if (controlPending.result !== undefined) {
        const result = await bounded(controlPending.result, true)
        controlSettled = true
        controlRejected = !result.ok
      }
      if (!nestedRejected || !controlRejected || cleanupErrorEvents !== 0) failed = true
      closeEventsObserved = true
    } catch {
      failed = true
    }
  }
  t.diagnostic(JSON.stringify({
    passed: !failed, reentrant, sentinelObserved, completeParse, differs, restored, standaloneClientMatches,
    moduleIdentity, boundaryMatches, payloadValid, anomalyObserved, baselineLength, parseLength,
    closedAll, closeEventsObserved, nestedSettled, nestedRejected, controlSettled, controlRejected, cleanupErrorEvents,
  }))
  if (failed) throw new Error('diagnostic failed')
})
