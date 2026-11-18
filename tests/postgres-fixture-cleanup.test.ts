import test from 'node:test';
import assert from 'node:assert/strict';
import {Client, Pool} from 'pg';
import {postgresFixture} from './support/postgres-fixture.ts';

type Failure = 'adminConnectDriverTimeout' | 'dropDatabaseDriverTimeout' | 'grantDriverTimeout' | 'adminConnect' | 'adminConnectHang' | 'lock' | 'lockHang' | 'createDatabase' | 'databaseLate' | 'databaseLateReject' | 'databaseExists' | 'setupConnect' |
  'poolEnd' | 'poolHang' | 'setupEnd' | 'setupHang' | 'roleExists' | 'roleUnknown' | 'roleHang' | 'grant' | 'grantHang' | 'dropDatabase' | 'dropDatabaseHang' | 'dropRole' | 'adminEnd';

async function withFake(failure: Failure | undefined, run: (fake: {
  events: string[];
  error: Error;
  database: () => string;
  login: () => string;
  releaseLateDatabase: () => void;
}) => Promise<void>) {
  const previousEnv = Object.getOwnPropertyDescriptor(process.env, 'PM_TEST_DATABASE_URL');
  const patches: Array<() => void> = [];
  const events: string[] = [];
  const error = Object.assign(new Error(failure === 'adminConnectDriverTimeout' ? 'timeout expired' : failure === 'dropDatabaseDriverTimeout' || failure === 'grantDriverTimeout' ? 'Query read timeout' : 'synthetic failure'), failure === 'roleExists' ? {code: '42710'} : failure === 'databaseExists' ? {code: '42P04'} : {});
  const clients = new WeakMap<object, string>();
  let connections = 0;
  let database = '';
  let login = '';
  let releaseLateDatabase:(()=>void)|undefined;
  let adminQueryOutstanding = false;

  function patch(target: object, key: string, value: unknown) {
    const previous = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, {value, writable: true, configurable: true});
    patches.push(() => previous ? Object.defineProperty(target, key, previous) : Reflect.deleteProperty(target, key));
  }
  function clientName(client: object) {
    const name = clients.get(client);
    assert.ok(name, 'operation on an unconnected fake client');
    return name;
  }

  try {
    process.env.PM_TEST_DATABASE_URL = 'postgresql://synthetic:synthetic@127.0.0.1/pm_workspace_test';
    patch(Client.prototype, 'connect', async function(this: Client) {
      const name = ++connections === 1 ? 'admin' : 'setup';
      assert.ok(connections <= 2, 'unexpected client connection');
      clients.set(this, name);
      events.push(`${name}.connect`);
      const settings=this as unknown as {_connectionTimeoutMillis:number;connectionParameters:{query_timeout:number}};
      assert.ok(settings._connectionTimeoutMillis>0,'driver connect deadline required');
      assert.ok(settings.connectionParameters.query_timeout>0,'driver query deadline required');
      assert.ok(this.listenerCount('error')>0,'owned client needs an error listener');
      const stream=this.connection.stream;
      patch(stream,'destroy',function(this:typeof stream){events.push(`${name}.destroy`);return this;});
      if (name === 'admin' && (failure === 'adminConnect' || failure === 'adminConnectDriverTimeout')) throw error;
      if (name === 'admin' && failure === 'adminConnectHang') return new Promise<void>(()=>{});
      if (name === 'setup' && failure === 'setupConnect') throw error;
    });
    patch(Client.prototype, 'query', async function(this: Client, sql: unknown) {
      const name = clientName(this);
      if (name === 'admin' && adminQueryOutstanding) {
        events.push('admin.queryWhileOutstanding');
        throw new Error('query attempted while another query remains outstanding');
      }
      assert.equal(typeof sql, 'string');
      const text = sql as string;
      if (name === 'admin') {
        if (/^select pg_advisory_lock\(/i.test(text)) {
          events.push('admin.lock');
          if (failure === 'lock') throw error;
          if (failure === 'lockHang') return new Promise<never>(()=>{});
        } else if (/^create database\b/i.test(text)) {
          const match = /^create database (pm_workspace_test_[a-f0-9]+)$/i.exec(text);
          assert.ok(match, 'unexpected database creation');
          database = match[1];
          events.push(`admin.create:${database}`);
          if (failure === 'createDatabase' || failure === 'databaseExists') throw error;
          if (failure === 'databaseLate') return new Promise(resolve=>{releaseLateDatabase=()=>resolve({rows:[],rowCount:0});});
          if (failure === 'databaseLateReject') return new Promise((_,reject)=>{releaseLateDatabase=()=>reject(error);});
        } else if (/^drop database\b/i.test(text)) {
          const match = /^drop database (\w+)( with \(force\))?$/i.exec(text);
          events.push(match ? `admin.dropDatabase:${match[1]}` : 'admin.unexpectedDrop');
          if(match?.[2])events.push('admin.forcedDisconnect');
          if (failure === 'dropDatabaseDriverTimeout') {
            adminQueryOutstanding = true;
            throw error;
          }
          if (failure === 'dropDatabase' || ((failure === 'poolHang' || failure === 'setupHang') && !match?.[2])) throw error;
          if (failure === 'dropDatabaseHang') return new Promise<never>(()=>{});
        } else if (/^drop role\b/i.test(text)) {
          const match = /^drop role if exists (\w+)$/i.exec(text);
          events.push(match ? `admin.dropRole:${match[1]}` : 'admin.unexpectedDrop');
          if (failure === 'dropRole') throw error;
        } else {
          events.push('admin.otherQuery');
        }
      } else {
        const match = /^create role (pm_test_[a-f0-9]+) login password /i.exec(text);
        if (match) {
          login = match[1];
          events.push(`setup.createRole:${login}`);
          if (failure === 'roleExists' || failure === 'roleUnknown') throw error;
          if (failure === 'roleHang') return new Promise<never>(()=>{});
        } else if (/^grant pm_kpi_server to pm_test_[a-f0-9]+;?$/i.test(text)) {
          events.push('setup.grant');
          if (failure === 'grant' || failure === 'grantDriverTimeout') throw error;
          if (failure === 'grantHang') return new Promise<never>(()=>{});
        }
        // All other SQL, including migrations, is discarded rather than executed.
      }
      return {rows: [], rowCount: 0};
    });
    patch(Client.prototype, 'end', async function(this: Client) {
      const name = clientName(this);
      events.push(`${name}.end`);
      if (name === 'admin' && failure === 'adminEnd') throw error;
      if (name === 'setup' && failure === 'setupEnd') throw error;
      if (name === 'setup' && failure === 'setupHang') return new Promise<void>(()=>{});
    });
    patch(Pool.prototype, 'connect', async () => { throw new Error('unexpected pool connection'); });
    patch(Pool.prototype, 'query', async () => { throw new Error('unexpected pool query'); });
    patch(Pool.prototype, 'end', async () => {
      events.push('pool.end');
      if (failure === 'poolEnd') throw error;
      if (failure === 'poolHang') return new Promise<void>(()=>{});
    });
    await run({events, error, database: () => database, login: () => login,
      releaseLateDatabase:()=>{assert.ok(releaseLateDatabase);releaseLateDatabase();}});
  } finally {
    for (const restore of patches.reverse()) restore();
    if (previousEnv) Object.defineProperty(process.env, 'PM_TEST_DATABASE_URL', previousEnv);
    else delete process.env.PM_TEST_DATABASE_URL;
  }
}

function cleanup(events: string[]) {
  return events.filter(event => /^(pool\.end|setup\.(end|destroy)|admin\.(end|destroy|dropDatabase:|dropRole:|forcedDisconnect|unexpectedDrop|otherQuery))/.test(event));
}

function containsError(actual: unknown, expected: Error, seen = new Set<unknown>()): boolean {
  if (actual === expected) return true;
  if (!actual || typeof actual !== 'object' || seen.has(actual)) return false;
  seen.add(actual);
  const nested = actual as {cause?: unknown; errors?: unknown[]};
  return containsError(nested.cause, expected, seen) ||
    (Array.isArray(nested.errors) && nested.errors.some(item => containsError(item, expected, seen)));
}

async function rejectsWith(operation: () => Promise<unknown>, expected: Error) {
  let rejected = false;
  let caught:unknown;
  try {
    await operation();
  } catch (actual) {
    rejected = true;
    caught=actual;
    assert.ok(containsError(actual, expected), 'original failure must be surfaced');
  }
  assert.ok(rejected, 'operation must reject');
  return caught;
}

async function boundedRejection(operation:Promise<unknown>):Promise<unknown>{
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    return await Promise.race([
      operation.then(()=>{throw Error('operation unexpectedly resolved');},error=>error),
      new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('operation did not settle in the test deadline')),1000);})
    ]);
  }finally{if(timer)clearTimeout(timer);}
}

test('fixture cleans up synthetic PostgreSQL resources', async t => {
  await t.test('admin connection failure attempts to end its client', async () => {
    await withFake('adminConnect', async ({events, error}) => {
      await rejectsWith(() => postgresFixture(), error);
      assert.deepEqual(events, ['admin.connect', 'admin.end']);
    });
  });
  await t.test('lock failure ends admin without dropping a database', async () => {
    await withFake('lock', async ({events, error}) => {
      await rejectsWith(() => postgresFixture(), error);
      assert.deepEqual(events, ['admin.connect', 'admin.lock', 'admin.end']);
    });
  });

  await t.test('unknown database creation outcome is not treated as ownership', async () => {
    await withFake('createDatabase', async ({events, error, database}) => {
      const actual=await rejectsWith(() => postgresFixture(), error);
      assert.match(database(), /^pm_workspace_test_[a-f0-9]+$/);
      assert.ok(actual instanceof Error);assert.ok(actual.message.includes(database()));
      assert.doesNotMatch(actual.message,/synthetic:synthetic|127\.0\.0\.1/);
      assert.deepEqual(events, ['admin.connect', 'admin.lock', `admin.create:${database()}`, 'admin.end']);
    });
  });
  await t.test('preexisting database is never dropped', async () => {
    await withFake('databaseExists', async ({events, error, database}) => {
      await rejectsWith(() => postgresFixture(), error);
      assert.deepEqual(events, ['admin.connect', 'admin.lock', `admin.create:${database()}`, 'admin.end']);
    });
  });

  await t.test('setup connection failure cleans the acknowledged database', async () => {
    await withFake('setupConnect', async ({events, error, database}) => {
      await rejectsWith(() => postgresFixture(), error);
      assert.match(database(), /^pm_workspace_test_[a-f0-9]+$/);
      assert.deepEqual(events, [
        'admin.connect', 'admin.lock', `admin.create:${database()}`,
        'setup.connect', 'setup.end', `admin.dropDatabase:${database()}`, 'admin.end'
      ]);
    });
  });

  for (const failure of [undefined, 'poolEnd', 'setupEnd', 'dropDatabase', 'dropRole', 'adminEnd'] as const) {
    await t.test(failure ? `${failure} does not prevent independent cleanup` : 'successful close control', async () => {
      await withFake(failure, async ({events, error, database, login}) => {
        const fixture = await postgresFixture();
        assert.match(database(), /^pm_workspace_test_[a-f0-9]+$/);
        assert.match(login(), /^pm_test_[a-f0-9]+$/);
        assert.deepEqual(events.filter(e => e.startsWith('setup.createRole:')), [`setup.createRole:${login()}`]);
        if (failure) await rejectsWith(() => fixture.close(), error);
        else await fixture.close();
        assert.deepEqual(cleanup(events), [
          'pool.end', 'setup.end', `admin.dropDatabase:${database()}`,
          ...(failure==='dropDatabase'?[]:[`admin.dropRole:${login()}`]), 'admin.end'
        ]);
      });
    });
  }

  await t.test('existing login is not owned or dropped', async () => {
    await withFake('roleExists', async ({events, error, database, login}) => {
      await rejectsWith(() => postgresFixture(), error);
      assert.match(database(), /^pm_workspace_test_[a-f0-9]+$/);
      assert.match(login(), /^pm_test_[a-f0-9]+$/);
      assert.deepEqual(events.filter(e => e.startsWith('setup.createRole:')), [`setup.createRole:${login()}`]);
      assert.deepEqual(cleanup(events), ['setup.end', `admin.dropDatabase:${database()}`, 'admin.end']);
    });
  });
  await t.test('unknown login creation is not treated as ownership', async () => {
    await withFake('roleUnknown', async ({events, error, database, login}) => {
      const actual=await rejectsWith(() => postgresFixture(), error);
      assert.match(login(), /^pm_test_[a-f0-9]+$/);
      assert.ok(actual instanceof Error);assert.ok(actual.message.includes(login()));
      assert.doesNotMatch(actual.message,/synthetic:synthetic|127\.0\.0\.1/);
      assert.deepEqual(cleanup(events), ['setup.end', `admin.dropDatabase:${database()}`, 'admin.end']);
    });
  });
  await t.test('grant failure cleans the already-created login and database', async () => {
    await withFake('grant', async ({events, error, database, login}) => {
      await rejectsWith(() => postgresFixture(), error);
      assert.ok(events.includes('setup.grant'));
      assert.deepEqual(cleanup(events), ['setup.end', `admin.dropDatabase:${database()}`, `admin.dropRole:${login()}`, 'admin.end']);
    });
  });
  await t.test('setup and cleanup failures are both observable', async () => {
    await withFake('setupEnd', async ({events, error, database}) => {
      const original=new Error('synthetic migration failure');
      let actual:unknown;
      try {await postgresFixture({beforeMigration:async()=>{throw original;}});} catch(caught) {actual=caught;}
      assert.ok(containsError(actual,original));assert.ok(containsError(actual,error));
      assert.deepEqual(cleanup(events), ['setup.end', `admin.dropDatabase:${database()}`, 'admin.end']);
    });
  });
  await t.test('concurrent and repeated close calls do not repeat cleanup', async () => {
    await withFake(undefined, async ({events, database, login}) => {
      const f=await postgresFixture();
      await Promise.all([f.close(),f.close()]);await f.close();
      assert.deepEqual(cleanup(events), ['pool.end','setup.end',`admin.dropDatabase:${database()}`,`admin.dropRole:${login()}`,'admin.end']);
    });
  });
  await t.test('failed close remains failed without repeating uncertain cleanup', async () => {
    await withFake('poolEnd', async ({events,error,database,login}) => {
      const f=await postgresFixture();
      const outcomes=await Promise.allSettled([f.close(),f.close()]);
      for(const outcome of outcomes){assert.equal(outcome.status,'rejected');if(outcome.status==='rejected')assert.ok(containsError(outcome.reason,error));}
      await rejectsWith(()=>f.close(),error);
      assert.deepEqual(cleanup(events), ['pool.end','setup.end',`admin.dropDatabase:${database()}`,`admin.dropRole:${login()}`,'admin.end']);
    });
  });
  await t.test('an owned client error is surfaced instead of becoming unhandled or ignored',async()=>{
    await withFake(undefined,async({events,error,database,login})=>{
      const f=await postgresFixture();
      assert.doesNotThrow(()=>f.admin.emit('error',error));
      await rejectsWith(()=>f.close(),error);
      assert.deepEqual(cleanup(events),['pool.end','setup.end',`admin.dropDatabase:${database()}`,`admin.dropRole:${login()}`,'admin.end']);
    });
  });
  await t.test('invalid timeout is rejected before opening a client',async()=>{
    await withFake(undefined,async({events})=>{
      for(const timeoutMs of [0,-1,NaN,Infinity,2147483648])await assert.rejects(postgresFixture({timeoutMs}),RangeError);
      assert.deepEqual(events,[]);
    });
  });
  for(const failure of ['adminConnectHang','lockHang'] as const){
    await t.test(`${failure} times out and ends the attempted admin connection`,async()=>{
      await withFake(failure,async({events})=>{
        const actual=await boundedRejection(postgresFixture({timeoutMs:25}));
        assert.ok(actual instanceof Error);assert.match(actual.message,/timeout|timed out/i);
        assert.ok(events.includes('admin.destroy'));assert.ok(events.includes('admin.end'));
        assert.ok(events.indexOf('admin.destroy')<events.indexOf('admin.end'));
        assert.equal(events.some(event=>event.startsWith('admin.drop')),false);
      });
    });
  }
  for(const failure of ['poolHang','setupHang'] as const){
    await t.test(`${failure} times out and later cleanup steps are attempted`,async()=>{
      await withFake(failure,async({events,database,login})=>{
        const f=await postgresFixture({timeoutMs:25});
        const actual=await boundedRejection(f.close());
        assert.ok(actual instanceof Error);
        assert.ok(actual.message.includes(database()));assert.ok(actual.message.includes(login()));
        assert.deepEqual(cleanup(events),['pool.end','setup.end',...(failure==='setupHang'?['setup.destroy']:[]),`admin.dropDatabase:${database()}`,'admin.end']);
      });
    });
  }
  await t.test('late database acknowledgement after timeout never triggers a drop or setup',async()=>{
    await withFake('databaseLate',async({events,database,releaseLateDatabase})=>{
      const actual=await boundedRejection(postgresFixture({timeoutMs:25}));
      assert.ok(actual instanceof Error);assert.ok(actual.message.includes(database()));
      assert.deepEqual(events,['admin.connect','admin.lock',`admin.create:${database()}`,'admin.destroy','admin.end']);
      releaseLateDatabase();await new Promise<void>(resolve=>setImmediate(resolve));
      assert.deepEqual(events,['admin.connect','admin.lock',`admin.create:${database()}`,'admin.destroy','admin.end']);
    });
  });
  await t.test('late database rejection after timeout is observed without unhandled rejection',async()=>{
    await withFake('databaseLateReject',async({events,database,releaseLateDatabase})=>{
      const unhandled:unknown[]=[];const listener=(reason:unknown)=>{unhandled.push(reason);};
      process.on('unhandledRejection',listener);
      try{
        const actual=await boundedRejection(postgresFixture({timeoutMs:25}));
        assert.ok(actual instanceof Error);assert.ok(actual.message.includes(database()));
        releaseLateDatabase();await new Promise<void>(resolve=>setImmediate(resolve));
        assert.deepEqual(unhandled,[]);
        assert.deepEqual(events,['admin.connect','admin.lock',`admin.create:${database()}`,'admin.destroy','admin.end']);
      }finally{process.off('unhandledRejection',listener);}
    });
  });
  await t.test('timed-out login creation is reported and never dropped',async()=>{
    await withFake('roleHang',async({events,database,login})=>{
      const actual=await boundedRejection(postgresFixture({timeoutMs:25}));
      assert.ok(actual instanceof Error);assert.ok(actual.message.includes(login()));
      assert.deepEqual(cleanup(events),['setup.destroy','setup.end',`admin.dropDatabase:${database()}`,'admin.end']);
    });
  });
  await t.test('timed-out grant still cleans the acknowledged login and database',async()=>{
    await withFake('grantHang',async({events,database,login})=>{
      const actual=await boundedRejection(postgresFixture({timeoutMs:25}));
      assert.ok(actual instanceof Error);assert.ok(events.includes('setup.grant'));
      assert.deepEqual(cleanup(events),['setup.destroy','setup.end',`admin.dropDatabase:${database()}`,`admin.dropRole:${login()}`,'admin.end']);
    });
  });
  await t.test('simulated driver connect timeout attempts to destroy admin', async () => {
    await withFake('adminConnectDriverTimeout', async ({events, error}) => {
      await rejectsWith(() => postgresFixture(), error);
      assert.deepEqual(events, ['admin.connect', 'admin.destroy', 'admin.end']);
    });
  });
  await t.test('simulated driver grant timeout attempts setup and resource cleanup', async () => {
    await withFake('grantDriverTimeout', async ({events, error, database, login}) => {
      await rejectsWith(() => postgresFixture(), error);
      assert.match(database(), /^pm_workspace_test_[a-f0-9]+$/);
      assert.match(login(), /^pm_test_[a-f0-9]+$/);
      assert.ok(events.includes('setup.grant'));
      assert.deepEqual(cleanup(events), ['setup.destroy', 'setup.end', `admin.dropDatabase:${database()}`, `admin.dropRole:${login()}`, 'admin.end']);
    });
  });
  await t.test('simulated driver database drop timeout sends no later admin query', async () => {
    await withFake('dropDatabaseDriverTimeout', async ({events, error, database, login}) => {
      const f = await postgresFixture();
      assert.match(database(), /^pm_workspace_test_[a-f0-9]+$/);
      assert.match(login(), /^pm_test_[a-f0-9]+$/);
      const actual = await rejectsWith(() => f.close(), error);
      assert.ok(actual instanceof AggregateError);
      assert.ok(actual.message.includes(database()));
      assert.ok(actual.message.includes(login()));
      assert.ok(actual.errors.some((item: unknown) => item instanceof Error && item.message.includes('Login drop was not attempted')));
      assert.equal(events.includes('admin.queryWhileOutstanding'), false);
      assert.deepEqual(cleanup(events), ['pool.end', 'setup.end', `admin.dropDatabase:${database()}`, 'admin.destroy', 'admin.end']);
    });
  });
  await t.test('timed-out database drop terminates admin and does not queue a role drop',async()=>{
    await withFake('dropDatabaseHang',async({events,database,login})=>{
      const f=await postgresFixture({timeoutMs:25});
      const actual=await boundedRejection(f.close());
      assert.ok(actual instanceof Error);assert.ok(actual.message.includes(database()));assert.ok(actual.message.includes(login()));
      assert.deepEqual(cleanup(events),['pool.end','setup.end',`admin.dropDatabase:${database()}`,'admin.destroy','admin.end']);
    });
  });
});
