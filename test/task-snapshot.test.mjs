import test from 'node:test'
import assert from 'node:assert/strict'
const api = await import('../lib/task-snapshot.mjs').catch(() => ({}))
function requireApi() { assert.equal(typeof api.createTaskSnapshot, 'function', 'whitelisted snapshot projection must exist'); assert.equal(typeof api.parseTaskSnapshot, 'function') }
function record(engine = 'motrix', index = 1) { return { ref: engine + ':stable-' + index, publicRef: engine + ':native-' + index, nativeId: 'native-' + index, engineId: engine, owner: 's:owner-a', createdAt: 100, updatedAt: 200, sequence: index, saveDir: 'C:/owned/downloads', task: { status: 'downloading', name: 'a.bin', bytesDone: 5, bytesTotal: 10, speedBps: 1, progress: 50, etaSec: 5 }, history: [{ status: 'queued', at: 100 }], submission: { idempotencyKey: 'dl-key-1', phase: 'dispatching' } } }

test('snapshot projection preserves task identity and excludes all input, transport and error secrets', () => {
  requireApi()
  const records = ['motrix', 'direct', 'ytdlp', 'hf'].map((id, i) => ({ ...record(id, i + 1), url: 'https://user:RAW_SECRET@example.com/a?token=SIGNED_SECRET', downloadUrl: 'https://example.com?signature=SIGNED_SECRET', input: { headers: { authorization: 'AUTH_SECRET', cookie: 'COOKIE_SECRET' } }, env: { HF_TOKEN: 'ENV_SECRET' }, argv: ['--cookies', 'COOKIE_SECRET'], localToken: 'MOTRIX_SECRET', task: { ...record(id, i + 1).task, error: 'fetch https://example.com?token=ERROR_SECRET', hint: 'Bearer HINT_SECRET' } }))
  const snapshot = api.createTaskSnapshot(records, { revision: 3, now: () => 300 })
  const encoded = JSON.stringify(snapshot)
  assert.doesNotMatch(encoded, /RAW_SECRET|SIGNED_SECRET|AUTH_SECRET|COOKIE_SECRET|ENV_SECRET|MOTRIX_SECRET|ERROR_SECRET|HINT_SECRET|authorization|headers|argv|localToken|downloadUrl|"url"/)
  assert.equal(snapshot.schema_version, 1)
  assert.equal(snapshot.revision, 3)
  assert.equal(snapshot.updated_at, 300)
  assert.equal(snapshot.records.length, 4)
  const stored = snapshot.records[0]
  assert.equal(stored.ref, 'motrix:stable-1')
  assert.equal(stored.task_ref, 'motrix:native-1')
  assert.equal(stored.native_id, 'native-1')
  assert.equal(stored.owner, 's:owner-a')
  assert.equal(stored.task.bytes_done, 5)
  assert.equal(stored.task.bytes_total, 10)
  assert.equal(stored.task.status, 'downloading')
  assert.equal(stored.intent.idempotency_key, 'dl-key-1')
  assert.equal(stored.intent.phase, 'dispatching')
  assert.deepEqual(api.parseTaskSnapshot(JSON.parse(encoded)), snapshot)
})

test('snapshot keeps bounded status history and error classification without raw error text', () => {
  requireApi()
  const r = record()
  r.task = { ...r.task, status: 'failed', errorCode: 'E_IO', error: 'Bearer TOP_SECRET', hint: 'TOP_SECRET', finishedAt: 250 }
  r.history = Array.from({ length: 150 }, (_, at) => ({ status: 'downloading', at, error: 'TOP_SECRET' }))
  const snapshot = api.createTaskSnapshot([r], { revision: 1, now: () => 300 })
  assert.equal(snapshot.records[0].history.length, 100)
  assert.equal(snapshot.records[0].task.error_code, 'E_IO')
  assert.equal(snapshot.records[0].task.finished_at, 250)
  assert.doesNotMatch(JSON.stringify(snapshot), /TOP_SECRET|"error"|"hint"/)
})

test('snapshot display fields drop credential-bearing URLs rather than persisting them as names or paths', () => {
  requireApi()
  const r = record()
  r.saveDir = 'https://user:PATH_SECRET@example.com?token=PATH_SECRET'
  r.task = { ...r.task, name: 'https://example.com/a?token=NAME_SECRET', finalPath: 'https://example.com?token=FINAL_SECRET', files: ['C:/owned/a.bin', 'https://example.com?token=FILE_SECRET'] }
  const encoded = JSON.stringify(api.createTaskSnapshot([r], { revision: 1, now: () => 300 }))
  assert.doesNotMatch(encoded, /PATH_SECRET|NAME_SECRET|FINAL_SECRET|FILE_SECRET/)
  assert.match(encoded, /C:\/owned\/a.bin/)
})

for (const mutate of [
  value => { value.schema_version = 2 },
  value => { value.revision = -1 },
  value => { value.records[0].owner = '' },
  value => { value.records[0].task_ref = 'direct:foreign' },
  value => { value.records[0].native_id = 'different' },
  value => { value.records[0].task.status = 'pretending' },
  value => { value.records[0].task.bytes_done = Infinity },
  value => { value.records[0].headers = { authorization: 'BAD_SECRET' } },
  value => { value.records.push(structuredClone(value.records[0])) },
]) test('stored snapshot rejects invalid identity, version, fields or state: ' + mutate.toString(), () => {
  requireApi()
  const value = api.createTaskSnapshot([record()], { revision: 1, now: () => 300 })
  mutate(value)
  assert.throws(() => api.parseTaskSnapshot(value), error => error.code === 'E_STORAGE_CORRUPT' || error.code === 'E_STORAGE_VERSION')
})

test('persisted native aliases cannot collide across two different owners', () => {
  requireApi()
  const r = record('motrix', 2)
  r.publicRef = 'motrix:native-1'; r.nativeId = 'native-1'; r.owner = 's:owner-b'
  assert.throws(() => api.createTaskSnapshot([record(), r], { revision: 1, now: () => 300 }), error => error.code === 'E_STORAGE_CORRUPT')
})
