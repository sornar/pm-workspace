import * as net from 'node:net'
import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { Client } from 'pg'

const LIMIT = 65536
const DEADLINE = 3000

type Phase = 'startup' | 'p1' | 'b1' | 'd1' | 'e1' | 's1' | 'p2' | 'c2' | 's2' | 'p3' | 'c3' | 's3' | 'forge' | 'held' | 'control' | 'baseline-held' | 'baseline-ready' | 'forged-start' | 'ready-held' | 'overlapped' | 'done'
type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown }
type WireError = Error & { code: string; constraint: string }
type TraceEvent = 'ready-queued' | 'ready-observed' | 'q3' | 'q4' | 'q5' | 'q6' | 'q7' | 'baseline-pending' | 'forged-ready'

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

function outcome<T>(promise: Promise<T>): Promise<Outcome<T>> {
  return promise.then<Outcome<T>, Outcome<T>>(
    (value) => ({ ok: true, value }),
    (error: unknown) => ({ ok: false, error }),
  )
}

function isWireError(value: unknown): value is WireError {
  if (!(value instanceof Error)) return false
  const fields = value as Error & { code?: unknown; constraint?: unknown }
  return typeof fields.code === 'string' && typeof fields.constraint === 'string'
}

function frame(type: string, payload: Buffer = Buffer.alloc(0)): Buffer {
  assert.equal(type.length, 1)
  assert.ok(payload.length + 5 <= LIMIT)
  const header = Buffer.alloc(5)
  header.write(type, 0, 1, 'ascii')
  header.writeUInt32BE(payload.length + 4, 1)
  return Buffer.concat([header, payload])
}

function int32(value: number): Buffer {
  const buffer = Buffer.alloc(4)
  buffer.writeInt32BE(value, 0)
  return buffer
}

const ready = (): Buffer => frame('Z', Buffer.from('I'))
const backendError = (): Buffer => frame('E', Buffer.from('SERROR\0C23514\0Msynthetic\0nsynthetic_constraint\0\0'))

class Reader {
  private offset = 0
  private readonly data: Buffer
  constructor(data: Buffer) { this.data = data }
  byte(): number {
    assert.ok(this.offset < this.data.length)
    return this.data[this.offset++]
  }
  u16(): number {
    assert.ok(this.offset + 2 <= this.data.length)
    const value = this.data.readUInt16BE(this.offset)
    this.offset += 2
    return value
  }
  i32(): number {
    assert.ok(this.offset + 4 <= this.data.length)
    const value = this.data.readInt32BE(this.offset)
    this.offset += 4
    return value
  }
  cstring(): string {
    const end = this.data.indexOf(0, this.offset)
    assert.ok(end >= this.offset)
    const value = this.data.toString('utf8', this.offset, end)
    this.offset = end + 1
    return value
  }
  bytes(length: number): Buffer {
    assert.ok(length >= 0 && length <= this.data.length - this.offset)
    const value = this.data.subarray(this.offset, this.offset + length)
    this.offset += length
    return value
  }
  end(): void { assert.equal(this.offset, this.data.length) }
}

function validateStartup(packet: Buffer): void {
  const reader = new Reader(packet.subarray(4))
  assert.equal(reader.i32(), 196608)
  const fields = new Map<string, string>()
  while (true) {
    const key = reader.cstring()
    if (key === '') break
    assert.ok(!fields.has(key))
    fields.set(key, reader.cstring())
  }
  reader.end()
  assert.equal(fields.get('user'), 'synthetic')
  assert.equal(fields.get('database'), 'synthetic')
  for (const [key, value] of fields) {
    if (key === 'user' || key === 'database' || key === 'application_name' || key === 'options') {
      assert.equal(value, 'synthetic')
    } else if (key === 'client_encoding') {
      assert.equal(value, 'UTF8')
    } else {
      throw new Error('unexpected startup field')
    }
  }
}

function validatePayload(type: string, payload: Buffer): void {
  const reader = new Reader(payload)
  if (type === 'P') {
    assert.equal(reader.cstring(), '')
    assert.equal(reader.cstring(), 'SELECT $1')
    assert.equal(reader.u16(), 0)
  } else if (type === 'B') {
    assert.equal(reader.cstring(), '')
    assert.equal(reader.cstring(), '')
    const formats = reader.u16()
    assert.ok(formats === 0 || formats === 1)
    for (let i = 0; i < formats; i++) assert.equal(reader.u16(), 0)
    assert.equal(reader.u16(), 1)
    assert.equal(reader.i32(), 1)
    assert.ok(reader.bytes(1).equals(Buffer.from('1')))
    const results = reader.u16()
    assert.ok(results === 0 || results === 1)
    for (let i = 0; i < results; i++) assert.equal(reader.u16(), 0)
  } else if (type === 'D') {
    assert.equal(reader.byte(), 80)
    assert.equal(reader.cstring(), '')
  } else if (type === 'E') {
    assert.equal(reader.cstring(), '')
    assert.equal(reader.i32(), 0)
  } else if (type === 'C') {
    assert.equal(reader.byte(), 83)
    assert.equal(reader.cstring(), '')
  } else if (type === 'Q') {
    const text = reader.cstring()
    assert.ok(['SELECT 3','SELECT 4','SELECT 5','SELECT 6','SELECT 7'].includes(text))
  } else {
    assert.ok(type === 'S' || type === 'X')
  }
  reader.end()
}

test('synthetic wire error and forged public events', {timeout: 30000}, async (t) => {
  const fatal = deferred<Error>()
  const listening = deferred<boolean>()
  const serverClosed = deferred<void>()
  const forgeReceived = deferred<void>()
  const baselineHeld = deferred<void>()
  const baselineSecondReceived = deferred<void>()
  const readyHeld = deferred<void>()
  const overlapReceived = deferred<void>()
  const sockets = new Set<net.Socket>()
  const socketClosures = new Set<Promise<void>>()
  const readyListeners = new Set<() => void>()
  const server = net.createServer()
  const state: { phase: Phase; peer: net.Socket | undefined; cleaning: boolean; failed: boolean; closing: boolean } = {
    phase: 'startup', peer: undefined, cleaning: false, failed: false, closing: false,
  }
  let wireErrors = 0
  let wireReadies = 0
  let publicReadies = 0
  const timeline: TraceEvent[] = []
  let publicErrors = 0
  let priorError: WireError | undefined
  let firstObserved: unknown
  let forgedObserved = false
  let forgedReadyReleased = false
  let overlapBeforeWireReady = false
  let normalWaitedForWire = false
  let baselinePendingBeforeReady = false
  let timelineOrdered = false
  let errorFieldsStable = false
  let clientCloseObserved = false
  let serverCloseObserved = false
  let baselineReadyBefore = 0
  let baselineSecondAfterWire = false
  let localCallbackCalls = 0
  let localErrorCallbacks = 0
  let localSuccessCallbacks = 0
  let client: Client | undefined
  let clientClosed: Promise<void> | undefined
  let listenStarted = false

  function trace(event: TraceEvent): void {
    assert.ok(timeline.length < 128)
    timeline.push(event)
  }

  function fail(): void {
    state.failed = true
    fatal.resolve(new Error('diagnostic failure'))
  }

  async function bounded<T>(promise: Promise<T>, cleanup = false): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('deadline')), DEADLINE)
    })
    try {
      if (cleanup) return await Promise.race([promise, timeout])
      const failure = fatal.promise.then((error): never => { throw error })
      return await Promise.race([promise, timeout, failure])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  function closeServer(): void {
    if (state.closing || !server.listening) return
    state.closing = true
    try {
      server.close((error?: Error) => {
        serverCloseObserved = true
        if (error) fail()
        serverClosed.resolve()
      })
    } catch {
      fail()
      serverClosed.resolve()
    }
  }

  function send(socket: net.Socket, data: Buffer): void {
    assert.ok(data.length <= LIMIT && !socket.destroyed && socket.writable)
    socket.write(data)
  }

  function countedReady(): Buffer {
    wireReadies++
    trace('ready-queued')
    return ready()
  }

  server.on('error', () => {
    fail()
    listening.resolve(false)
  })
  server.on('listening', () => {
    listening.resolve(true)
    if (state.cleaning) closeServer()
  })
  server.on('connection', (socket: net.Socket) => {
    sockets.add(socket)
    const closed = deferred<void>()
    socketClosures.add(closed.promise)
    socket.on('error', fail)
    socket.once('close', () => {
      sockets.delete(socket)
      closed.resolve()
      if (!state.cleaning) fail()
    })
    if (state.cleaning || state.peer !== undefined) {
      if (!state.cleaning) fail()
      socket.destroy()
      return
    }
    state.peer = socket
    let buffer: Buffer = Buffer.alloc(0)
    let startup = true
    socket.on('data', (chunk: Buffer) => {
      try {
        assert.ok(buffer.length + chunk.length <= LIMIT)
        buffer = Buffer.concat([buffer, chunk])
        while (true) {
          const header = startup ? 4 : 5
          if (buffer.length < header) break
          const length = buffer.readUInt32BE(startup ? 0 : 1)
          assert.ok(length >= (startup ? 9 : 4))
          const total = length + (startup ? 0 : 1)
          assert.ok(total <= LIMIT)
          if (buffer.length < total) break
          const packet = buffer.subarray(0, total)
          buffer = buffer.subarray(total)
          if (startup) {
            validateStartup(packet)
            startup = false
            state.phase = 'p1'
            send(socket, Buffer.concat([frame('R', int32(0)), frame('K', Buffer.concat([int32(1), int32(2)])), countedReady()]))
            continue
          }
          const type = String.fromCharCode(packet[0])
          const payload = packet.subarray(5)
          validatePayload(type, payload)
          if (type === 'Q') {
            const text = payload.toString('utf8', 0, payload.length - 1)
            if (text === 'SELECT 3') trace('q3')
            else if (text === 'SELECT 4') trace('q4')
            else if (text === 'SELECT 5') trace('q5')
            else if (text === 'SELECT 6') trace('q6')
            else if (text === 'SELECT 7') trace('q7')
          }
          if (type === 'X') {
            assert.ok(state.cleaning && state.phase === 'done')
            socket.end()
          } else if (state.phase === 'p1' && type === 'P') {
            state.phase = 'b1'; send(socket, frame('1'))
          } else if (state.phase === 'b1' && type === 'B') {
            state.phase = 'd1'; send(socket, frame('2'))
          } else if (state.phase === 'd1' && type === 'D') {
            state.phase = 'e1'; send(socket, frame('n'))
          } else if (state.phase === 'e1' && type === 'E') {
            state.phase = 's1'; wireErrors++; send(socket, backendError())
          } else if (state.phase === 's1' && type === 'S') {
            state.phase = 'p2'; send(socket, countedReady())
          } else if (state.phase === 'p2' && type === 'P') {
            state.phase = 'c2'; send(socket, frame('1'))
          } else if (state.phase === 'c2' && type === 'C') {
            state.phase = 's2'; send(socket, frame('3'))
          } else if (state.phase === 's2' && type === 'S') {
            state.phase = 'p3'; send(socket, countedReady())
          } else if (state.phase === 'p3' && type === 'P') {
            state.phase = 'c3'; send(socket, frame('1'))
          } else if (state.phase === 'c3' && type === 'C') {
            state.phase = 's3'; send(socket, frame('3'))
          } else if (state.phase === 's3' && type === 'S') {
            state.phase = 'forge'; send(socket, countedReady())
          } else if (state.phase === 'forge' && type === 'Q') {
            assert.ok(payload.equals(Buffer.from('SELECT 3\0')))
            state.phase = 'held'; forgeReceived.resolve()
          } else if (state.phase === 'control' && type === 'Q') {
            assert.ok(payload.equals(Buffer.from('SELECT 4\0')))
            state.phase = 'baseline-held'; baselineHeld.resolve()
          } else if (state.phase === 'baseline-ready' && type === 'Q') {
            assert.ok(payload.equals(Buffer.from('SELECT 5\0')))
            baselineSecondAfterWire = wireReadies > baselineReadyBefore
            state.phase = 'forged-start'; baselineSecondReceived.resolve()
            send(socket, Buffer.concat([frame('C', Buffer.from('SELECT 1\0')), countedReady()]))
          } else if (state.phase === 'forged-start' && type === 'Q') {
            assert.ok(payload.equals(Buffer.from('SELECT 6\0')))
            state.phase = 'ready-held'; readyHeld.resolve()
          } else if (state.phase === 'ready-held' && type === 'Q') {
            assert.ok(payload.equals(Buffer.from('SELECT 7\0')))
            state.phase = 'overlapped'; overlapReceived.resolve()
          } else {
            throw new Error('unexpected message')
          }
        }
      } catch {
        fail()
        socket.destroy()
      }
    })
    socket.on('end', () => {
      if (buffer.length !== 0) fail()
    })
  })

  function nextReady(current: Client): Promise<void> {
    const d = deferred<void>()
    const listener = (): void => {
      readyListeners.delete(listener)
      d.resolve()
    }
    readyListeners.add(listener)
    current.connection.once('readyForQuery', listener)
    return d.promise
  }

  try {
    listenStarted = true
    server.listen(0, '127.0.0.1')
    assert.equal(await bounded(listening.promise), true)
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    assert.equal(address.address, '127.0.0.1')
    client = new Client({
      host: '127.0.0.1', port: address.port, ssl: false,
      user: 'synthetic', database: 'synthetic', password: 'synthetic',
      application_name: 'synthetic', options: 'synthetic', client_encoding: 'UTF8',
      statement_timeout: false, lock_timeout: 0, idle_in_transaction_session_timeout: 0,
      pipeline: false, connectionTimeoutMillis: DEADLINE,
    })
    const current = client
    current.on('error', fail)
    current.connection.on('error', fail)
    current.connection.stream.on('error', fail)
    const closed = deferred<void>()
    clientClosed = closed.promise
    current.connection.stream.once('close', () => {clientCloseObserved = true; closed.resolve()})
    current.connection.on('readyForQuery', () => {publicReadies++; trace('ready-observed')})
    current.connection.on('errorMessage', (error: unknown) => {
      publicErrors++
      if (publicErrors === 1) firstObserved = error
      if (priorError !== undefined && error === priorError) forgedObserved = true
    })
    await bounded(current.connect())

    let barrier = nextReady(current)
    const first = outcome(current.query<{ [key: string]: never }, [number]>({ text: 'SELECT $1', values: [1] }))
    const firstResult = await bounded(first)
    await bounded(barrier)
    assert.ok(!firstResult.ok)
    assert.ok(isWireError(firstResult.error))
    priorError = firstResult.error
    assert.equal(firstObserved, priorError)
    assert.equal(priorError.code, '23514')
    assert.equal(priorError.constraint, 'synthetic_constraint')
    const stableFields = [priorError.code, priorError.constraint, priorError.name, priorError.message]
    assert.equal(wireErrors, 1)
    assert.equal(publicErrors, 1)

    barrier = nextReady(current)
    const reused = priorError
    const second = outcome(current.query<{ [key: string]: never }, [{ toPostgres(): never }]>({
      text: 'SELECT $1', values: [{ toPostgres(): never { throw reused } }],
    }))
    const secondResult = await bounded(second)
    await bounded(barrier)
    assert.ok(!secondResult.ok)
    assert.equal(secondResult.error, priorError)
    assert.equal(wireErrors, 1)
    assert.equal(publicErrors, 1)
    assert.equal(forgedObserved, false)

    // The callback form can receive an error and then a later success callback.
    barrier = nextReady(current)
    const callbackFailure = deferred<unknown>()
    current.query<{ [key: string]: never }, [{ toPostgres(): never }]>(
      {text: 'SELECT $1', values: [{toPostgres(): never {throw reused}}]},
      (error: Error | null) => {
        localCallbackCalls++
        if (error) {localErrorCallbacks++; callbackFailure.resolve(error)}
        else localSuccessCallbacks++
      },
    )
    assert.equal(await bounded(callbackFailure.promise), priorError)
    await bounded(barrier)
    assert.equal(localCallbackCalls, 2)
    assert.equal(localErrorCallbacks, 1)
    assert.equal(localSuccessCallbacks, 1)
    assert.equal(publicErrors, 1)
    assert.equal(wireErrors, 1)

    barrier = nextReady(current)
    const forged = outcome(current.query<{ [key: string]: never }>('SELECT 3'))
    await bounded(forgeReceived.promise)
    assert.equal(wireErrors, 1)
    current.connection.emit('errorMessage', priorError)
    assert.equal(publicErrors, 2)
    assert.equal(forgedObserved, true)
    assert.equal(wireErrors, 1)
    assert.equal(state.phase, 'held')
    const peer = state.peer
    assert.ok(peer)
    state.phase = 'control'
    send(peer, countedReady())
    const forgedResult = await bounded(forged)
    await bounded(barrier)
    assert.ok(!forgedResult.ok)
    assert.equal(forgedResult.error, priorError)
    assert.equal(wireErrors, 1)

    // Baseline: the second simple query remains queued until a wire Ready.
    const driver = current as unknown as {readyForQuery: boolean; _activeQuery: unknown; _queryQueue: unknown[]}
    const baselineFirst = outcome(current.query<{ [key: string]: never }>('SELECT 4'))
    await bounded(baselineHeld.promise)
    const baselineSecond = outcome(current.query<{ [key: string]: never }>('SELECT 5'))
    assert.ok(driver._activeQuery)
    assert.equal(driver.readyForQuery, false)
    assert.equal(driver._queryQueue.length, 1)
    assert.equal(state.phase, 'baseline-held')
    const beforeBaseline = wireReadies
    let baselineSettled = false
    void baselineFirst.then(() => {baselineSettled = true})
    await bounded(new Promise<void>(resolve => setImmediate(resolve)))
    assert.equal(baselineSettled, false)
    assert.equal(driver._queryQueue.length, 1)
    assert.equal(state.phase, 'baseline-held')
    assert.equal(wireReadies, beforeBaseline)
    baselinePendingBeforeReady = true
    trace('baseline-pending')
    baselineReadyBefore = wireReadies
    barrier = nextReady(current)
    state.phase = 'baseline-ready'
    send(peer, Buffer.concat([frame('C', Buffer.from('SELECT 1\0')), countedReady()]))
    assert.ok((await bounded(baselineFirst)).ok)
    await bounded(barrier)
    await bounded(baselineSecondReceived.promise)
    assert.ok((await bounded(baselineSecond)).ok)
    assert.ok(baselineSecondAfterWire)
    const pendingIndex = timeline.lastIndexOf('baseline-pending')
    const baselineQueuedIndex = timeline.findIndex((event, index) => index > pendingIndex && event === 'ready-queued')
    const baselineObservedIndex = timeline.findIndex((event, index) => index > baselineQueuedIndex && event === 'ready-observed')
    const baselineSecondIndex = timeline.lastIndexOf('q5')
    assert.ok(pendingIndex >= 0 && baselineQueuedIndex > pendingIndex && baselineObservedIndex > baselineQueuedIndex && baselineSecondIndex > baselineObservedIndex)
    assert.equal(publicReadies, wireReadies)
    normalWaitedForWire = true

    // Deliberately inject a public event while a different query is held.
    const wireReadyBefore = wireReadies
    const heldQuery = outcome(current.query<{ [key: string]: never }>('SELECT 6'))
    await bounded(readyHeld.promise)
    const control = outcome(current.query<{ [key: string]: never }>('SELECT 7'))
    assert.ok(driver._activeQuery)
    assert.equal(driver.readyForQuery, false)
    assert.equal(driver._queryQueue.length, 1)
    assert.equal(state.phase, 'ready-held')
    const publicReadyBefore = publicReadies
    trace('forged-ready')
    current.connection.emit('readyForQuery', {status: 'I'})
    assert.equal(publicReadies, publicReadyBefore + 1)
    const heldResult = await bounded(heldQuery)
    assert.ok(heldResult.ok)
    assert.equal(wireReadies, wireReadyBefore)
    forgedReadyReleased = true
    await bounded(overlapReceived.promise)
    assert.equal(state.phase, 'overlapped')
    assert.equal(wireReadies, wireReadyBefore)
    overlapBeforeWireReady = true
    const forgedIndex = timeline.lastIndexOf('forged-ready')
    const forgedObservedIndex = timeline.findIndex((event, index) => index > forgedIndex && event === 'ready-observed')
    const overlappedIndex = timeline.lastIndexOf('q7')
    assert.ok(forgedIndex >= 0 && forgedObservedIndex > forgedIndex && overlappedIndex > forgedObservedIndex)
    assert.equal(timeline.slice(forgedIndex + 1, overlappedIndex + 1).includes('ready-queued'), false)
    timelineOrdered = true
    barrier = nextReady(current)
    state.phase = 'done'
    // Only now does the fake server send a completion and Ready frame.
    send(peer, Buffer.concat([frame('C', Buffer.from('SELECT 1\0')), countedReady()]))
    const controlResult = await bounded(control)
    await bounded(barrier)
    assert.ok(controlResult.ok)
    assert.equal(controlResult.value.command, 'SELECT')
    assert.equal(controlResult.value.rowCount, 1)
    assert.equal(wireErrors, 1)
    assert.equal(publicErrors, 2)
    assert.equal(localCallbackCalls, 2)
    assert.equal(localErrorCallbacks, 1)
    assert.equal(localSuccessCallbacks, 1)
    assert.deepEqual([priorError.code, priorError.constraint, priorError.name, priorError.message], stableFields)
    errorFieldsStable = true
    assert.equal(state.phase, 'done')
  } catch {
    fail()
  } finally {
    state.cleaning = true
    if (client) {
      for (const listener of readyListeners) client.connection.removeListener('readyForQuery', listener)
      readyListeners.clear()
      try { await bounded(client.end(), true) } catch { fail() }
      client.connection.stream.destroy()
    }
    for (const socket of sockets) socket.destroy()
    if (listenStarted) {
      try { await bounded(listening.promise, true) } catch { fail() }
      closeServer()
      if (state.closing) {
        try { await bounded(serverClosed.promise, true) } catch { fail() }
      }
    }
    if (clientClosed) {
      try { await bounded(clientClosed, true) } catch { fail() }
    }
    try { await bounded(Promise.all([...socketClosures]), true) } catch { fail() }
    if (server.listening || sockets.size !== 0 || (client && !client.connection.stream.destroyed)) fail()
  }
  t.diagnostic(JSON.stringify({passed: !state.failed, wireErrors, publicErrors, serverEventIdentity: firstObserved === priorError, forgedObserved, forgedReadyReleased, overlapBeforeWireReady, normalWaitedForWire, baselinePendingBeforeReady, timelineOrdered, timeline, errorFieldsStable, localCallbackCalls, localErrorCallbacks, localSuccessCallbacks, phase: state.phase, serverClosed: !server.listening, serverCloseObserved, socketsClosed: sockets.size === 0, clientClosed: !client || client.connection.stream.destroyed, clientCloseObserved}))
  if (state.failed) throw new Error('diagnostic failed')
})
