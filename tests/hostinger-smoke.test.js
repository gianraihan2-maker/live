'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createServer } = require('node:net');
const test = require('node:test');
const freelanceTargets = require('../freelance-target-engine');
const hostTargetPlan = require('../host-target-plan');
const carryover = require('../carryover-engine');
const platformParser = require('../platform-parser');
const mysqlState = require('../mysql-state-store');
const reportExport = require('../report-export');

const ROOT = path.resolve(__dirname, '..');
const TEST_IMAGE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p6cAAAAASUVORK5CYII=';

function createFakeMySqlPool(shared = { meta: null, chunks: [], privateConfigs: new Map(), authSessions: new Map() }) {
  if (!(shared.privateConfigs instanceof Map)) shared.privateConfigs = new Map();
  if (!(shared.authSessions instanceof Map)) shared.authSessions = new Map();
  const pool = {
    async execute(sql, values = []) {
      if (/^SELECT 1 AS connected/.test(sql)) return [[{ connected: 1 }], []];
      if (/^CREATE TABLE IF NOT EXISTS/.test(sql)) return [{ affectedRows: 0 }, []];
      if (/DELETE FROM ciomy_auth_sessions WHERE expires_at_ms < \?/.test(sql)) {
        let affectedRows = 0;
        for (const [tokenHash, row] of shared.authSessions) if (Number(row.expires_at_ms) < Number(values[0])) { shared.authSessions.delete(tokenHash); affectedRows += 1; }
        return [{ affectedRows }, []];
      }
      if (/INSERT INTO ciomy_auth_sessions/.test(sql)) {
        shared.authSessions.set(values[0], { token_hash:values[0], payload:values[1], created_at_ms:values[2], last_seen_at_ms:values[3], expires_at_ms:values[4] });
        return [{ affectedRows:1 }, []];
      }
      if (/SELECT payload, created_at_ms, last_seen_at_ms, expires_at_ms FROM ciomy_auth_sessions/.test(sql)) {
        const row = shared.authSessions.get(values[0]);
        return [row ? [{ ...row }] : [], []];
      }
      if (/DELETE FROM ciomy_auth_sessions WHERE token_hash = \?/.test(sql)) {
        const affectedRows = shared.authSessions.delete(values[0]) ? 1 : 0;
        return [{ affectedRows }, []];
      }
      if (/SELECT config_key, nonce, auth_tag, ciphertext, updated_at_ms/.test(sql)) {
        return [[...shared.privateConfigs.values()].map(row => ({
          ...row,
          nonce: Buffer.from(row.nonce),
          auth_tag: Buffer.from(row.auth_tag),
          ciphertext: Buffer.from(row.ciphertext)
        })), []];
      }
      if (/INSERT INTO ciomy_private_config/.test(sql)) {
        shared.privateConfigs.set(values[0], {
          config_key: values[0],
          nonce: Buffer.from(values[1]),
          auth_tag: Buffer.from(values[2]),
          ciphertext: Buffer.from(values[3]),
          updated_at_ms: values[4]
        });
        return [{ affectedRows: 1 }, []];
      }
      if (/SELECT format_version/.test(sql)) return [shared.meta ? [{ ...shared.meta }] : [], []];
      if (/SELECT chunk_index, chunk_payload/.test(sql)) return [shared.chunks.map(row => ({ ...row })), []];
      throw new Error(`Unexpected fake-pool query: ${sql}`);
    },
    async getConnection() {
      let stagedMeta = shared.meta ? { ...shared.meta } : null;
      let stagedChunks = shared.chunks.map(row => ({ ...row }));
      return {
        async beginTransaction() {
          stagedMeta = shared.meta ? { ...shared.meta } : null;
          stagedChunks = shared.chunks.map(row => ({ ...row }));
        },
        async execute(sql, values = []) {
          if (/DELETE FROM ciomy_state_snapshot_chunks/.test(sql)) {
            stagedChunks = [];
            return [{ affectedRows: 1 }, []];
          }
          if (/INSERT INTO ciomy_state_snapshot_chunks/.test(sql)) {
            stagedChunks.push({ state_key: values[0], chunk_index: values[1], chunk_payload: Buffer.from(values[2]) });
            return [{ affectedRows: 1 }, []];
          }
          if (/INSERT INTO ciomy_state_snapshot_meta/.test(sql)) {
            stagedMeta = {
              state_key: values[0],
              format_version: values[1],
              chunk_count: values[2],
              payload_bytes: values[3],
              payload_sha256: values[4],
              updated_at_ms: values[5]
            };
            return [{ affectedRows: 1 }, []];
          }
          throw new Error(`Unexpected fake-connection query: ${sql}`);
        },
        async commit() { shared.meta = stagedMeta; shared.chunks = stagedChunks; },
        async rollback() {},
        release() {}
      };
    },
    async end() {}
  };
  return pool;
}

test('Hostinger MySQL state store: config, chunk checksum, migration, save, and restore', async () => {
  assert.equal(mysqlState.databaseConfigFromEnv({}), null, 'no database variables must preserve local JSON mode');
  assert.throws(
    () => mysqlState.databaseConfigFromEnv({ DB_HOST: '127.0.0.1', DB_USER: 'ciomy', DB_NAME: 'ciomy' }),
    /DB_PASSWORD/,
    'partial database configuration must fail instead of silently using JSON'
  );
  const dbConfig = mysqlState.databaseConfigFromEnv({ DB_HOST: '127.0.0.1', DB_USER: 'ciomy', DB_PASSWORD: 'secret', DB_NAME: 'ciomy' });
  assert.equal(dbConfig.host, '127.0.0.1');
  assert.equal(dbConfig.port, 3306);
  assert.equal(dbConfig.password, 'secret');

  const original = { schemaVersion: 34, hosts: [{ id: 'host-a', name: 'Host A' }], liveReports: [] };
  const compressed = mysqlState.compressState(original);
  const chunks = mysqlState.splitSnapshot(compressed, 1024);
  assert.deepEqual(mysqlState.decodeSnapshot(chunks, { expectedChunkCount: chunks.length, expectedBytes: compressed.length }), original);
  assert.throws(() => mysqlState.decodeSnapshot(chunks, { checksum: '0'.repeat(64) }), /integritas/);

  const temporaryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ciomy-mysql-state-smoke-'));
  const stateFile = path.join(temporaryDir, 'state.json');
  const shared = { meta: null, chunks: [], privateConfigs: new Map(), authSessions: new Map() };
  const env = { DB_HOST: '127.0.0.1', DB_USER: 'ciomy', DB_PASSWORD: 'temporary-test-secret', DB_NAME: 'ciomy' };
  const encryptionKey = crypto.randomBytes(32);
  const localPrivateConfigs = {
    email: { host: 'smtp.example.test', user: 'ciomy@example.test', password: 'smtp-test-password', updatedAt: new Date().toISOString() },
    whatsapp: { phoneNumberId: '123456789', accessToken: 'whatsapp-test-token', updatedAt: new Date().toISOString() }
  };
  try {
    const firstStore = mysqlState.createMySqlStateStore({ env, createPool: () => createFakeMySqlPool(shared), logger: { info() {}, error() {} } });
    const firstStart = await firstStore.initialize({
      initialState: original,
      stateFile,
      localStateExistsAtStart: false,
      privateConfigs: localPrivateConfigs,
      privateConfigEncryptionKey: encryptionKey
    });
    assert.equal(firstStart.migrated, true, 'an empty database must receive the existing state exactly once');
    assert.deepEqual(firstStart.privateConfigs, localPrivateConfigs, 'existing private SMTP/WhatsApp configuration must migrate into MySQL');
    assert.equal(shared.privateConfigs.size, 2, 'both private integration configurations must have database records');
    const privateRows = [...shared.privateConfigs.values()];
    const serializedCiphertext = Buffer.concat(privateRows.map(row => row.ciphertext)).toString('utf8');
    assert.ok(!serializedCiphertext.includes('smtp-test-password'), 'SMTP password must not appear as plaintext in the database ciphertext');
    assert.ok(!serializedCiphertext.includes('whatsapp-test-token'), 'WhatsApp token must not appear as plaintext in the database ciphertext');
    assert.deepEqual(firstStore.getPrivateConfig('email'), localPrivateConfigs.email);
    localPrivateConfigs.email = { ...localPrivateConfigs.email, password: 'smtp-rotated-password', updatedAt: new Date().toISOString() };
    await firstStore.enqueuePrivateConfig('email', localPrivateConfigs.email);
    await firstStore.waitForWrites();
    assert.equal(firstStore.getStatus().healthy, true, 'runtime integration config writes must be confirmed by MySQL');
    assert.ok(![...shared.privateConfigs.values()].some(row => row.ciphertext.toString('utf8').includes('smtp-rotated-password')));
    const tokenHash = crypto.createHash('sha256').update('temporary-session-token').digest('hex');
    const sessionPayload = { role:'PIC', name:'PIC Smoke', picId:'pic-smoke' };
    const sessionNow = Date.now();
    await firstStore.saveAuthSession(tokenHash, sessionPayload, sessionNow, sessionNow, sessionNow + 30000);
    assert.deepEqual((await firstStore.loadAuthSession(tokenHash)).payload, sessionPayload, 'auth sessions must be persisted and readable from MySQL by token hash');
    assert.ok(![...shared.authSessions.values()].some(row => String(row.payload).includes('temporary-session-token')), 'raw session tokens must never be stored in MySQL');
    const updated = { ...original, liveReports: [{ id: 'report-1', hostId: 'host-a', gmv: 12345 }] };
    await firstStore.enqueueState(updated);
    await firstStore.waitForWrites();
    assert.equal(firstStore.getStatus().healthy, true);
    await firstStore.close();

    const secondStore = mysqlState.createMySqlStateStore({ env, createPool: () => createFakeMySqlPool(shared), logger: { info() {}, error() {} } });
    const secondStart = await secondStore.initialize({
      initialState: original,
      stateFile,
      localStateExistsAtStart: false,
      privateConfigs: {},
      privateConfigEncryptionKey: encryptionKey
    });
    assert.equal(secondStart.restored, true, 'an existing MySQL snapshot must restore on startup');
    assert.deepEqual(secondStart.state, updated);
    assert.deepEqual(secondStart.privateConfigs, localPrivateConfigs, 'private SMTP/WhatsApp configuration must restore from MySQL without local source files');
    assert.deepEqual(secondStore.getPrivateConfig('whatsapp'), localPrivateConfigs.whatsapp);
    assert.deepEqual((await secondStore.loadAuthSession(tokenHash)).payload, sessionPayload, 'auth session must remain available after a fresh store starts');
    await secondStore.deleteAuthSession(tokenHash);
    assert.equal(await secondStore.loadAuthSession(tokenHash), null, 'logout must remove the persistent session');
    assert.deepEqual(JSON.parse(fs.readFileSync(stateFile, 'utf8')), updated, 'the restored local recovery mirror must match MySQL');
    await secondStore.close();

    const wrongKeyStore = mysqlState.createMySqlStateStore({ env, createPool: () => createFakeMySqlPool(shared), logger: { info() {}, error() {} } });
    await assert.rejects(
      wrongKeyStore.initialize({ initialState: original, stateFile, localStateExistsAtStart: false, privateConfigEncryptionKey: crypto.randomBytes(32) }),
      /Koneksi\/penyimpanan MySQL Hostinger gagal/,
      'a missing or changed encryption key must fail closed rather than overwrite encrypted credentials'
    );
    assert.equal(shared.privateConfigs.size, 2, 'a failed decrypt must leave encrypted database values untouched');
  } finally {
    fs.rmSync(temporaryDir, { recursive: true, force: true });
  }
});

test('server-confirmed manual reports are retained in the visible PIC history', () => {
  const appJs = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  const declaration = appJs.match(/const mergeConfirmedLiveReports = \(current, confirmed\) => \{[\s\S]*?\n  \};/)?.[0];
  assert.ok(declaration, 'the client needs a confirmed-report merge for the immediate history update');
  const mergeConfirmedLiveReports = new Function(`${declaration}\nreturn mergeConfirmedLiveReports;`)();
  const rows = mergeConfirmedLiveReports(
    [{ id: 'old', reportRequestId: 'request-old', hostName: 'Old value' }],
    [
      { id: 'old', reportRequestId: 'request-old', hostName: 'Updated value' },
      { id: 'new', reportRequestId: 'request-new', hostName: 'New report' }
    ]
  );
  assert.equal(rows.length, 2, 'a response must update an existing record without duplicating it and append a new saved record');
  assert.equal(rows.find(report => report.id === 'old')?.hostName, 'Updated value');
  assert.equal(rows.find(report => report.id === 'new')?.hostName, 'New report');
  assert.match(appJs, /const confirmedReports = Array\.isArray\(result\.reports\)[\s\S]*?mergeConfirmedLiveReports\(result\.state\.liveReports, confirmedReports\)[\s\S]*?try \{ applyIncomingState\(result\.state\); \}/);
  assert.match(appJs, /const refreshPICReportHistory = async \(\) => \{[\s\S]*?await readRoleState\(\)/);
  assert.match(appJs, /const readRoleState = async \(url = '\/api\/state'\) => \{[\s\S]*?requestJson\(url, \{ cache: 'no-store', headers: authorizationHeaders\(\)/);
  assert.match(appJs, /if \(section === 'reports'\) void refreshPICReportHistory\(\);/);
});

test('core target, carryover, and CSV calculations', () => {
  const settings = { referenceMinutes: 60, gmvPerReference: 100, defaultShiftMinutes: 240, twinDateMultiplier: 2, day25Multiplier: 1.5 };
  const hosts = ['f1', 'f2', 'f3'].map((id, index) => ({ id, name: `Freelance ${index + 1}`, employment: 'Freelance', accountStatus: 'Aktif' }));
  const dayState = {
    hosts,
    schedules: [{ id: 's1', date: '2026-11-02', hostId: 'f1', scheduleType: 'individual', start: '09:00', end: '13:00', breakMode: 'Tanpa istirahat' }]
  };
  const redistributed = freelanceTargets.computeDateTargets(dayState, '2026-11-02', settings);
  assert.equal(redistributed.activeCount, 3);
  assert.equal(redistributed.scheduledCount, 1);
  assert.equal(redistributed.absentCount, 2);
  assert.equal(redistributed.rows.find(row => row.hostId === 'f1').targetGmv, 1200);
  assert.equal(redistributed.assignedGmv, redistributed.baselineTotalGmv, 'missed freelancer quotas must be redistributed without losing total GMV');
  assert.equal(freelanceTargets.computeDateTargets(dayState, '2026-11-10', settings).multiplier, 2);
  assert.equal(freelanceTargets.computeDateTargets(dayState, '2026-11-11', settings).multiplier, 2);
  assert.equal(freelanceTargets.computeDateTargets(dayState, '2026-11-25', settings).multiplier, 1.5);

  const scheduledMonth = {
    hosts,
    schedules: Array.from({ length: 30 }, (_, index) => ({
      id: `s-${index + 1}`,
      date: `2026-11-${String(index + 1).padStart(2, '0')}`,
      hostId: 'f1', scheduleType: 'individual', start: '09:00', end: '13:00', breakMode: 'Tanpa istirahat'
    })),
    freelanceTargetAsOfDate: '2026-11-01',
    freelanceActualGmvByHostDate: { '2026-11-01': { f1: 0 } }
  };
  const withDebt = freelanceTargets.computeMonthTargets(scheduledMonth, '2026-11', settings);
  const firstDay = withDebt.dates[0].rows.find(row => row.hostId === 'f1');
  const secondDay = withDebt.dates[1].rows.find(row => row.hostId === 'f1');
  assert.equal(withDebt.dayCount, 30);
  assert.ok(firstDay.targetGmv > 0);
  assert.equal(secondDay.carryInGmv, firstDay.targetGmv, 'a shortfall must carry into the next scheduled day');
  assert.equal(secondDay.targetGmv, secondDay.plannedTargetGmv + firstDay.targetGmv);

  const surplusState = { ...scheduledMonth, freelanceActualGmvByHostDate: { '2026-11-01': { f1: 1500 } } };
  const withSurplus = freelanceTargets.computeMonthTargets(surplusState, '2026-11', settings);
  assert.ok(withSurplus.dates[1].rows.find(row => row.hostId === 'f1').targetGmv < secondDay.plannedTargetGmv, 'a surplus must lower later targets');

  const rebalanced = hostTargetPlan.rebalanceGmv([
    { date: '2026-11-01', gmv: 300, gmvMode: 'manual' },
    { date: '2026-11-02', gmv: 0, gmvMode: 'automatic' },
    { date: '2026-11-03', gmv: 0, gmvMode: 'automatic' }
  ], 1000);
  assert.equal(rebalanced.valid, true);
  assert.equal(rebalanced.total, 1000);
  assert.deepEqual(rebalanced.rows.map(row => row.gmv), [300, 350, 350]);

  assert.deepEqual(platformParser.parseCsv('\uFEFFHost,GMV\r\n"Mila, Host",125000\r\n'), [['Host', 'GMV'], ['Mila, Host', '125000']]);
  const carryRows = carryover.computeCarryoverSeries({
    today: '2026-11-02', baseGmv: 1000, baseDurationMinutes: 60,
    rows: [{ date: '2026-11-01', eligible: true, actualGmv: 500, actualDurationMinutes: 30 }, { date: '2026-11-02', eligible: true, actualGmv: 0, actualDurationMinutes: 0 }]
  });
  assert.equal(carryRows[1].carryInGmv, 500);
  assert.equal(carryRows[1].effectiveGmvTarget, 1500);
});

test('weekly and IMC report pack uses the exact Host ranking, Week 4 remainder, and integrated totals', () => {
  const state = {
    hosts: [{ id:'mia', name:'Mia', employment:'Host Inti', dailyTarget:10000, dailyHoursTarget:1 }, { id:'bila', name:'Bila', employment:'Host Inti', dailyTarget:10000, dailyHoursTarget:1 }],
    studios: [{ name:'Studio 1', dailyHoursTarget:1 }], targets:{ globalDaily:20000 },
    schedules:[{ id:'s22', date:'2026-11-22', hostIds:['mia','bila'], scheduleType:'team', studio:'Studio 1', start:'09:00', end:'10:00' }],
    attendance:[{ id:'a22-mia', date:'2026-11-22', hostId:'mia', hostIds:['mia','bila'], scheduleId:'s22', scheduleType:'team', status:'Selesai', studio:'Studio 1', actualGmv:3000, actualOrders:3, actualDurationMinutes:60 }, { id:'a22-bila', date:'2026-11-22', hostId:'bila', hostIds:['mia','bila'], scheduleId:'s22', scheduleType:'team', status:'Selesai', studio:'Studio 1', actualGmv:3000, actualOrders:3, actualDurationMinutes:60 }],
    presenceRecords:[{ hostId:'mia', date:'2026-11-22', status:'Hadir' }, { hostId:'bila', date:'2026-11-22', status:'Hadir' }],
    liveReports:[{ id:'team-r22', date:'2026-11-22', hostId:'mia', hostName:'Mia', hostIds:['mia','bila'], sharedHostIds:['mia','bila'], scheduleType:'team', assignmentType:'team', attendanceId:'a22', scheduleId:'s22', fromStudio:'Studio 1', action:'finish', durationMinutes:60, hostContributionGmv:6000, hostContributionOrders:6, values:{ ctr:5, views:1000 } }],
    campaignEvents:[{ id:'c22', date:'2026-11-22', title:'Promo Free November' }],
    freeAllocationSettings:{ items:[{ id:'free-1', date:'2026-11-22', name:'Cheese Lite' }], allocations:[{ id:'allocation-1', date:'2026-11-22', warehouseName:'Garut', accountId:'acc-1', channel:'Shopee Official', platform:'Shopee', items:[{ freeItemId:'free-1', quantity:20 }] }] },
    freeStockAbsorptions:[{ id:'abs-1', date:'2026-11-22', warehouseName:'Garut', accountId:'acc-1', channel:'Shopee Official', platform:'Shopee', status:'Tersimpan', items:[{ freeItemId:'free-1', freeName:'Cheese Lite', quantity:5 }] }],
    liveAccounts:[{ id:'acc-1', name:'Shopee Official', platform:'Shopee', studio:'Studio 1' }],
    platformImports:[{ month:'2026-11', accountId:'acc-1', accountName:'Shopee Official', platform:'Shopee', dailyRecords:[{ date:'2026-11-22', gmv:6000, orders:6, views:1000, ctr:5, durationMinutes:60 }] }],
    hostViolations:[{ id:'v1', hostId:'mia', date:'2026-11-22', category:'Terlambat', detail:'Contoh pelanggaran', points:2, createdBy:'PIC' }]
  };
  const payrollRows = [{ hostId:'mia', hostName:'Mia', employment:'Host Inti', days:[{ date:'2026-11-22', attended:true, actualMinutes:60, baseAmount:50000, shiftBonus:5000, transportAmount:10000, overtimeMinutes:0, overtimeAmount:0, deficitRemaining:0 }] }];
  const hostRankingRows = [{ rankPosition:1, hostId:'mia', hostName:'Mia', employment:'Host Inti', hasData:true, score:91, tier:'Host Berlian', reports:1, gmv:3000, durationMinutes:60, attendanceRate:100, violationPenalty:2, lateLivePenalty:0, supportBonus:0 }];
  const weekly = reportExport.buildReportPack(state, { kind:'weekly', month:'2026-11', week:4, payrollRows, hostRankingRows });
  assert.equal(weekly.range.start, '2026-11-22');
  assert.equal(weekly.range.end, '2026-11-30');
  assert.equal(weekly.hostRows.find(row => row.hostId === 'mia').actualGmv, 3000);
  assert.equal(weekly.hostRows.find(row => row.hostId === 'bila').actualGmv, 3000);
  assert.deepEqual(weekly.attendanceRows.map(row => row.host).sort(), ['Bila', 'Mia'], 'co-host attendance lines must remain person-specific instead of duplicating the team name');
  assert.equal(weekly.hostRankingRows[0].host, 'Mia');
  assert.equal(weekly.hostRankingRows[0].score, 91);
  assert.equal(weekly.payroll.find(row => row.hostId === 'mia').totalAmount, 65000);
  assert.equal(weekly.freeStock[0].remaining, 15);
  assert.equal(weekly.studioPlatformRows[0].duration, 60);
  assert.equal(weekly.violations.length, 1);
  const imc = reportExport.buildReportPack(state, { kind:'imc', month:'2026-11', payrollRows, hostRankingRows });
  assert.equal(imc.weeklyBreakdown.length, 4);
  assert.equal(imc.weeklyBreakdown[3].start, '2026-11-22');
  assert.equal(imc.weeklyBreakdown[3].end, '2026-11-30');
});

function availablePort() {
  return new Promise((resolve, reject) => {
    const listener = createServer();
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', () => {
      const { port } = listener.address();
      listener.close(error => error ? reject(error) : resolve(port));
    });
  });
}

function makeCredentialFreeFixture() {
  const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'bootstrap-state.json'), 'utf8'));
  const scrub = value => {
    if (Array.isArray(value)) return value.forEach(scrub);
    if (!value || typeof value !== 'object') return;
    for (const key of Object.keys(value)) {
      if (/password(hash|vault|secret)?|code(hash|vault)?|token|smtp/i.test(key)) delete value[key];
      else scrub(value[key]);
    }
  };
  scrub(fixture);
  fixture.hosts = (fixture.hosts || []).map(host => ({ ...host, passwordConfigured: false }));
  return fixture;
}

async function waitForServer(baseUrl, child, readOutput) {
  const deadline = Date.now() + 15000;
  let lastError = null;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Server keluar saat startup. ${readOutput()}`);
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise(resolve => setTimeout(resolve, 120));
  }
  throw new Error(`Server tidak siap dalam 15 detik: ${lastError?.message || 'timeout'}. ${readOutput()}`);
}

test('server restores an authenticated session after a process restart', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ciomy-auth-session-restart-'));
  const port = await availablePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  fs.writeFileSync(path.join(dataDir, 'default-state.json'), JSON.stringify(makeCredentialFreeFixture()));
  let output = '';
  let child = null;
  const startServer = () => {
    child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
      cwd:ROOT,
      env:{ ...process.env, NODE_ENV:'test', CIOMY_TEST_MODE:'1', CIOMY_PRODUCTION:'false', CIOMY_DATA_DIR:dataDir, CIOMY_DISABLE_SCHEDULED_BACKUP:'true', CIOMY_CRON_SECRET:'', PORT:String(port) },
      stdio:['ignore','pipe','pipe']
    });
    child.stdout.on('data', chunk => { output += chunk.toString(); });
    child.stderr.on('data', chunk => { output += chunk.toString(); });
    return child;
  };
  const stopServer = async processHandle => {
    if (processHandle?.exitCode !== null) return;
    processHandle.kill('SIGTERM');
    await Promise.race([new Promise(resolve => processHandle.once('exit', resolve)), new Promise(resolve => setTimeout(resolve, 3000))]);
    if (processHandle.exitCode === null) processHandle.kill('SIGKILL');
  };
  t.after(async () => { await stopServer(child); fs.rmSync(dataDir, { recursive:true, force:true }); });

  await waitForServer(baseUrl, startServer(), () => output);
  const loginResponse = await fetch(`${baseUrl}/api/login`, {
    method:'POST', headers:{ 'Content-Type':'application/json' },
    body:JSON.stringify({ role:'PIC', username:`restart-smoke-${process.pid}`, password:'temporary-restart-smoke-password' })
  });
  const login = await loginResponse.json();
  assert.equal(loginResponse.status, 200, `PIC login failed before restart: ${login.message || ''}`);
  const tokenHash = crypto.createHash('sha256').update(login.token).digest('hex');
  const sessionFile = path.join(dataDir, 'auth-sessions.json');
  const savedSessions = JSON.parse(fs.readFileSync(sessionFile, 'utf8'));
  assert.ok(savedSessions[tokenHash], 'fallback session storage must index sessions by the SHA-256 token hash');
  assert.ok(!fs.readFileSync(sessionFile, 'utf8').includes(login.token), 'the raw session token must not be written to disk');
  if (process.platform !== 'win32') assert.equal(fs.statSync(sessionFile).mode & 0o777, 0o600, 'session storage file must be private');

  await stopServer(child);
  output = '';
  await waitForServer(baseUrl, startServer(), () => output);
  // A transient read failure must not be mistaken for an invalid session.
  const stored = fs.readFileSync(sessionFile);
  fs.writeFileSync(sessionFile, '{');
  const unavailable = await fetch(`${baseUrl}/api/state`, { headers:{ Authorization:`Bearer ${login.token}` } });
  assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.json()).code, 'SESSION_STORE_UNAVAILABLE');
  fs.writeFileSync(sessionFile, stored);
  const restoredStateResponse = await fetch(`${baseUrl}/api/state`, { headers:{ Authorization:`Bearer ${login.token}` } });
  const restoredState = await restoredStateResponse.json();
  assert.equal(restoredStateResponse.status, 200, `existing login session should survive restart: ${restoredState.message || ''}`);
  assert.equal(restoredState.state?.access?.role, 'PIC', 'the existing session must return PIC data after process restart');
  const headers = { Authorization: `Bearer ${login.token}` };
  const ticketFor = async channel => {
    const response = await fetch(`${baseUrl}/api/events/ticket?channel=${channel}`, { method: 'POST', headers });
    assert.equal(response.status, 200);
    const cookie = response.headers.get('set-cookie');
    assert.match(cookie, /HttpOnly/);
    return cookie.split(';')[0];
  };
  const first = await ticketFor('tab1');
  const second = await ticketFor('tab2');
  assert.notEqual(first.split('=')[0], second.split('=')[0]);
  const readStream = async (channel, cookie, since = '') => {
    const query = since ? '&since=' + encodeURIComponent(since) : '';
    const response = await fetch(`${baseUrl}/api/events?channel=${channel}${query}`, {
      headers: { cookie }, signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) { await response.body.cancel(); return response.status; }
    const reader = response.body.getReader();
    let data = '';
    try {
      while (!data.includes('data: ') || !data.split('data: ')[1].includes('\n\n')) {
        const part = await reader.read();
        if (part.done) break;
        data += Buffer.from(part.value).toString();
      }
      const message = JSON.parse(data.split('data: ')[1].split('\n\n')[0]);
      return since ? message : message.state.access.role;
    } finally { await reader.cancel(); }
  };
  assert.equal(await readStream('tab1', first), 'PIC');
  assert.equal(await readStream('tab1', first), 401, 'a consumed ticket must not open a public stream');
  assert.equal(await readStream('tab2', second), 'PIC');
  assert.equal(await readStream('tab1', await ticketFor('tab1')), 'PIC', 'reconnect with a fresh ticket');
  assert.ok(login.syncRevision && restoredState.syncRevision);
  assert.notEqual(restoredState.syncRevision, login.syncRevision, 'restart must invalidate a prior snapshot');
  assert.equal(restoredStateResponse.headers.get('content-encoding'), 'gzip');
  assert.equal(restoredStateResponse.headers.get('cache-control'), 'no-store');
  const currentTicket = await ticketFor('current');
  const unchanged = await readStream('current', currentTicket, restoredState.syncRevision);
  assert.equal(unchanged.unchanged, true);
  assert.equal(unchanged.state, undefined, 'no duplicate snapshot on fast path');
  assert.equal(unchanged.access.role, 'PIC');
  assert.equal(unchanged.access.picId, restoredState.state.access.picId);
  assert.equal(await readStream('current', currentTicket, restoredState.syncRevision), 401);
  const prior = await readStream('prior', await ticketFor('prior'), login.syncRevision);
  assert.equal(prior.state.access.role, 'PIC', 'old snapshot must receive fresh state');
  const pendingTicket = await ticketFor('pending');
  const logout = await fetch(`${baseUrl}/api/logout`, { method: 'POST', headers });
  assert.equal(logout.status, 200);
  assert.equal(await readStream('pending', pendingTicket), 401, 'logout must invalidate unconsumed tickets');
  const expired = await fetch(`${baseUrl}/api/state`, { headers });
  assert.equal(expired.status, 401);
  assert.equal((await expired.json()).code, 'SESSION_EXPIRED');
  assert.equal((await (await fetch(`${baseUrl}/api/state`)).json()).state.access.role, 'Public');
});

test('Hostinger package smoke: static assets, auth boundary, manual report, and persistence', async t => {
  const packageJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const packageLock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  assert.equal(packageLock.version, packageJson.version, 'package-lock version must match package.json');
  assert.equal(packageLock.packages?.['']?.version, packageJson.version, 'lockfile root version must match package.json');

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ciomy-hostinger-smoke-'));
  const port = await availablePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const fixturePath = path.join(dataDir, 'default-state.json');
  const fixture = makeCredentialFreeFixture();
  const scheduleDate = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  const fixtureHost = (fixture.hosts || []).find(host => host.accountStatus === 'Aktif');
  const fixtureStudio = (fixture.studios || []).find(item => item.status !== 'Nonaktif')?.name;
  const reportScheduleId = `smoke-report-schedule-${process.pid}`;
  const reportAttendanceId = `smoke-attendance-${process.pid}`;
  assert.ok(fixtureHost?.id && fixtureStudio, 'smoke fixture needs an active Host and studio');
  fixture.schedules.push({
    id:reportScheduleId,
    date:scheduleDate,
    hostId:fixtureHost.id,
    hostIds:[fixtureHost.id],
    scheduleType:'individual',
    studio:fixtureStudio,
    start:'09:00',
    end:'13:00',
    breakMode:'Tanpa istirahat'
  });
  fixture.attendance.push({
    id:reportAttendanceId,
    date:scheduleDate,
    hostId:fixtureHost.id,
    hostName:fixtureHost.name,
    status:'Selesai',
    studio:fixtureStudio,
    scheduleId:reportScheduleId,
    scheduleStart:'09:00',
    scheduleEnd:'13:00',
    assignedDurationMinutes:240,
    liveStartedAt:new Date(`${scheduleDate}T09:00:00+07:00`).toISOString(),
    liveEndedAt:new Date(`${scheduleDate}T13:00:00+07:00`).toISOString(),
    actualGmv:0,
    actualOrders:0,
    breakHistory:[]
  });
  fs.writeFileSync(fixturePath, JSON.stringify(fixture));

  let output = '';
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      CIOMY_TEST_MODE: '1',
      CIOMY_PRODUCTION: 'false',
      CIOMY_DATA_DIR: dataDir,
      CIOMY_DISABLE_SCHEDULED_BACKUP: 'true',
      CIOMY_CRON_SECRET: '',
      PORT: String(port)
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', chunk => { output += chunk.toString(); });
  child.stderr.on('data', chunk => { output += chunk.toString(); });

  t.after(async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([
        new Promise(resolve => child.once('exit', resolve)),
        new Promise(resolve => setTimeout(resolve, 3000))
      ]);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  await waitForServer(baseUrl, child, () => output);

  const healthResponse = await fetch(`${baseUrl}/api/health`);
  const health = await healthResponse.json();
  assert.equal(healthResponse.status, 200);
  assert.equal(health.ok, true);
  assert.equal(health.service, 'ciomy-live-dashboard');

  const pageResponse = await fetch(`${baseUrl}/`);
  const page = await pageResponse.text();
  assert.equal(pageResponse.status, 200);
  assert.match(page, /host-name-resolver=20261103-v1/, 'deployed HTML must reference the Host resolver fix');
  assert.match(page, /report-history-refresh=20261103-v1/, 'deployed HTML must reference the history refresh fix');
  assert.match(page, /live-controls=break-edit-20261104-v3/, 'deployed HTML must bust cache for the latest manual rest interval editor');
  const appAsset = page.match(/<script src="(app\.js\?[^"]+)"/)?.[1];
  assert.ok(appAsset?.startsWith(`app.js?v=${packageJson.version}-`), 'HTML must load the current app.js version');
  assert.match(appAsset, /multi-platform-free-stock=20261108-v1/);
  assert.match(appAsset, /weekly-export-four-periods=20261108-v2/);
  assert.match(appAsset, /sync-upload=20261216-login-v2/);
  assert.match(page, /<script src="app\.js[^"]*" defer><\/script>/);
  assert.equal(pageResponse.headers.get('content-encoding'), 'gzip');
  assert.match(pageResponse.headers.get('vary'), /Accept-Encoding/i);
  const noCompression = await fetch(baseUrl + '/', { headers: { 'Accept-Encoding': 'gzip;q=0, identity' } });
  assert.equal(noCompression.headers.get('content-encoding'), null);
  assert.equal(await noCompression.text(), page, 'compressed and plain pages must agree');
  assert.match(page, /Tanggal 22–akhir bulan/, 'Week 4 must include the remaining dates through month-end');
  assert.doesNotMatch(page, /data-download-week="5"/, 'weekly report export must not expose a Week 5');
  assert.match(page, /id="teamBreakRejoin"/, 'shared-host rest must offer the rejoin choice');
  assert.match(page, /id="teamBreakDurationValue"[^>]*max="720"/, 'shared-host rest duration must match the 12-hour server limit');
  assert.match(page, /id="manualReportBreakSection"/, 'PIC manual report must show the optional rest section');
  assert.match(page, /id="addManualReportBreak"/, 'PIC manual report must expose the add-rest button');

  const localAssets = new Set();
  for (const match of page.matchAll(/(?:src|href)=["']([^"']+)["']/g)) {
    const reference = match[1];
    if (/^(?:https?:|data:|#|mailto:|tel:|javascript:)/i.test(reference)) continue;
    localAssets.add(new URL(reference, `${baseUrl}/`).pathname);
  }
  const cssResponse = await fetch(`${baseUrl}/styles.css`);
  assert.equal(cssResponse.status, 200);
  const css = await cssResponse.text();
  for (const match of css.matchAll(/url\((?:"|')?([^"')]+)(?:"|')?\)/g)) {
    const reference = match[1].trim();
    if (/^(?:https?:|data:|#)/i.test(reference)) continue;
    localAssets.add(new URL(reference, `${baseUrl}/styles.css`).pathname);
  }
  for (const assetPath of localAssets) {
    const assetResponse = await fetch(new URL(assetPath, baseUrl));
    assert.equal(assetResponse.status, 200, `referenced local asset must be served: ${assetPath}`);
  }

  const appResponse = await fetch(`${baseUrl}/app.js?live-controls=break-edit-20261104-v3`);
  const app = await appResponse.text();
  assert.equal(appResponse.status, 200);
  assert.match(app, /const hostName = hostId =>/, 'the Host name resolver must be available in the app closure');
  assert.match(app, /team-member-break-started/, 'shared-host rest must update client state without submitting a report');
  assert.match(app, /if \(report\?\.isSharedAllocation && Number\.isFinite\(hostValue\)\)/, 'a zero-valued host allocation must not fall back to the whole team total');
  assert.match(app, /else if \(result\.action === 'team-exit'\) showToast/, 'team exit must keep the studio-live outcome clear');
  assert.match(fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8'), /requestUrl\.pathname === '\/api\/live\/team-member-break'/, 'Hostinger server must accept shared-host break actions');

  const privateFileResponse = await fetch(`${baseUrl}/data/default-state.json`);
  assert.equal(privateFileResponse.status, 403, 'private state files must not be served as static assets');

  const anonymousWrite = await fetch(`${baseUrl}/api/state`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ state: {} }) });
  assert.equal(anonymousWrite.status, 401, 'state writes must require an authenticated session');
  const anonymousManualReport = await fetch(`${baseUrl}/api/pic/live-report/create`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
  assert.equal(anonymousManualReport.status, 403, 'manual PIC report endpoint must reject anonymous requests');

  const loginResponse = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ role: 'PIC', username: `smoke-${process.pid}`, password: 'temporary-smoke-password' })
  });
  const login = await loginResponse.json();
  assert.equal(loginResponse.status, 200, 'isolated test PIC login must succeed');
  assert.equal(login.ok, true);
  assert.ok(login.token, 'login must return a session token');
  const activeHost = (login.state?.hosts || []).find(host => host.accountStatus === 'Aktif');
  const studio = (login.state?.studios || []).find(item => item.status !== 'Nonaktif')?.name;

  const upload = async (route, fileName, contents, fields) => {
    const response = await fetch(baseUrl + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${login.token}` },
      body: JSON.stringify({ ...fields, fileName, dataBase64: Buffer.from(contents).toString('base64') })
    });
    return { status: response.status, data: await response.json() };
  };
  const platformFields = { month: '2026-12', platform: 'TikTok', accountName: 'Smoke' };
  const broken = await upload('/api/platform-data/import', 'broken.xlsx', 'invalid', platformFields);
  assert.equal(broken.status, 422);
  assert.equal(broken.data.ok, false);
  const imported = await upload('/api/platform-data/import', 'daily.csv', 'Waktu,GMV dari LIVE\n2026-12-07,4321', platformFields);
  assert.equal(imported.status, 200, imported.data.message);
  assert.equal(imported.data.importRecord.summary.gmv, 4321);
  const preview = await upload('/api/pic/schedule/import', 'roster.csv',
    `Tanggal,Host,Studio,Mulai,Selesai\n${scheduleDate},"${activeHost.name}","${studio}",14:00,15:00`,
    { action: 'preview', options: { period: 'day', periodStart: scheduleDate } });
  assert.equal(preview.status, 200, preview.data.message);
  assert.equal(preview.data.preview.rows[0]?.hostId, activeHost.id);
  assert.equal(preview.data.preview.rows[0]?.date, scheduleDate);
  const afterPreview = await (await fetch(`${baseUrl}/api/state`, { headers: { Authorization: `Bearer ${login.token}` } })).json();
  assert.deepEqual(afterPreview.state.schedules, login.state.schedules, 'preview must not change the saved schedule');

  const exportMonth = scheduleDate.slice(0, 7);
  const exportDay = Number(scheduleDate.slice(8, 10));
  const exportWeek = Math.min(4, Math.ceil(exportDay / 7));
  const daysInExportMonth = new Date(Number(exportMonth.slice(0, 4)), Number(exportMonth.slice(5, 7)), 0).getDate();
  const longPayrollPayload = Array.from({ length: 40 }, (_, hostIndex) => ({
    hostId:`export-host-${hostIndex + 1}`, hostName:`Export Host ${hostIndex + 1}`, employment:'Host',
    days:Array.from({ length: daysInExportMonth }, (_, dayIndex) => ({ date:`${exportMonth}-${String(dayIndex + 1).padStart(2, '0')}`, attended:true, actualMinutes:240, baseAmount:80000, shiftBonus:10000, transportAmount:15000, overtimeMinutes:30, overtimeAmount:5000, deficitRemaining:0 }))
  }));
  const exportResponse = await fetch(`${baseUrl}/api/pic/report-export`, {
    method:'POST',
    headers:{ 'Content-Type':'application/json', Authorization:`Bearer ${login.token}` },
    body:JSON.stringify({ kind:'weekly', format:'docx', month:exportMonth, week:exportWeek, payrollRows:longPayrollPayload, hostRankingRows:[{ rankPosition:1, hostId:activeHost?.id || 'host-test', hostName:activeHost?.name || 'Host Test', employment:'Host', hasData:true, score:91, tier:'Host Berlian', reports:1, gmv:1000, durationMinutes:60, attendanceRate:100 }] })
  });
  assert.equal(exportResponse.status, 200, 'the report exporter must accept detailed payroll over POST without placing it in the URL');
  assert.match(exportResponse.headers.get('content-type') || '', /application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document/);
  const exportBytes = Buffer.from(await exportResponse.arrayBuffer());
  assert.equal(exportBytes.readUInt32LE(0), 0x04034b50, 'the report export must return a valid DOCX ZIP package');
  assert.ok(exportBytes.toString('utf8').includes('Host Berlian'), 'the report must include the submitted canonical host ranking tier');

  assert.ok(activeHost?.id, 'fixture must contain an active Host');
  assert.ok(studio, 'fixture must contain an active studio');

  const scheduleProbeDate = new Date(Date.parse(`${scheduleDate}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
  const scheduleResponse = await fetch(`${baseUrl}/api/pic/schedule/save`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${login.token}` },
    body: JSON.stringify({ date: scheduleProbeDate, hostId: activeHost.id, studio, start: '09:00', end: '13:00', breakMode: 'Tanpa istirahat' })
  });
  const scheduleResult = await scheduleResponse.json();
  assert.equal(scheduleResponse.status, 200, `PIC schedule save failed: ${scheduleResult.message || ''}`);
  assert.equal(scheduleResult.ok, true);
  assert.equal(scheduleResult.schedule.hostId, activeHost.id);

  const seededAttendanceResponse = await fetch(`${baseUrl}/api/state`, { headers:{ Authorization:`Bearer ${login.token}` } });
  const seededAttendanceState = await seededAttendanceResponse.json();
  assert.ok((seededAttendanceState.state?.attendance || []).some(item => item.id === reportAttendanceId), 'PIC test fixture attendance must be present in canonical server state');

  const reportResponse = await fetch(`${baseUrl}/api/pic/live-report/create`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${login.token}` },
    body: JSON.stringify({
      hostId: activeHost.id,
      date: scheduleDate,
      fromStudio: studio,
      start: '09:00',
      end: '13:00',
      breakIntervals: [{ start:'10:00', end:'10:15' }, { start:'12:00', end:'12:30' }],
      gmv: 12345,
      orders: 1,
      reportRequestId: `smoke-report-${process.pid}`,
      values: { 'manual-report-photo': TEST_IMAGE }
    })
  });
  const reportResult = await reportResponse.json();
  assert.equal(reportResponse.status, 200, `manual report create failed: ${reportResult.message || ''}`);
  assert.equal(reportResult.ok, true);
  assert.equal(reportResult.report.hostId, activeHost.id);
  assert.equal(reportResult.report.hostName, activeHost.name);
  assert.equal(reportResult.report.scheduleId, reportScheduleId, 'manual report must link to the existing schedule for that Host and studio');
  assert.equal(reportResult.report.grossDurationMinutes, 240);
  assert.equal(reportResult.report.breakDurationMinutes, 45, 'multiple manual rest breaks must add together');
  assert.equal(reportResult.report.actualDurationMinutes, 195, 'net report duration must subtract multiple break intervals once');

  const readOptions = { headers: { Authorization: `Bearer ${login.token}` } };
  const opening = await (await fetch(`${baseUrl}/api/state?reportMedia=on-demand`, readOptions)).json();
  const deferred = opening.state.liveReports.find(item => item.id === reportResult.report.id);
  assert.equal(deferred.mediaDeferred, true);
  assert.ok(JSON.stringify(deferred.values).includes('[media deferred:'));
  assert.ok(!JSON.stringify(deferred.values).includes(TEST_IMAGE));
  const mediaUrl = `${baseUrl}/api/live/report/media?reportId=${encodeURIComponent(deferred.id)}`;
  assert.equal((await fetch(mediaUrl)).status, 401);
  const media = await (await fetch(mediaUrl, readOptions)).json();
  assert.deepEqual(media.report.values, reportResult.report.values);
  const history = await (await fetch(`${baseUrl}/api/state`, readOptions)).json();
  assert.deepEqual(history.state.liveReports.find(item => item.id === deferred.id).values, media.report.values);

  const correctedStart = new Date(`${scheduleDate}T09:15:00+07:00`).toISOString();
  const correctedEnd = new Date(`${scheduleDate}T13:15:00+07:00`).toISOString();
  const reportUpdateResponse = await fetch(`${baseUrl}/api/pic/live-report/update`, {
    method:'POST',
    headers:{ 'Content-Type':'application/json', Authorization:`Bearer ${login.token}` },
    body:JSON.stringify({
      reportId:reportResult.report.id,
      values:{},
      accountReports:[],
      reportPatch:{ date:scheduleDate, action:'manual-pic', segmentStartedAt:correctedStart, segmentEndedAt:correctedEnd, breakIntervals:[{ start:'10:15', end:'10:30' }, { start:'12:00', end:'12:20' }] },
      attendancePatch:{ attendanceId:reportAttendanceId, date:scheduleDate, hostId:activeHost.id, status:'Selesai', studio, scheduleStart:'09:00', scheduleEnd:'13:00', liveStartedAt:correctedStart, liveEndedAt:correctedEnd, assignedDurationMinutes:240, actualLiveMinutesOverride:205, breakHistory:[{ id:'smoke-rest-1', source:'manual-pic-report', sourceReportId:reportResult.report.id, startedAt:new Date(`${scheduleDate}T10:15:00+07:00`).toISOString(), resumedAt:new Date(`${scheduleDate}T10:30:00+07:00`).toISOString() }, { id:'smoke-rest-2', source:'manual-pic-report', sourceReportId:reportResult.report.id, startedAt:new Date(`${scheduleDate}T12:00:00+07:00`).toISOString(), resumedAt:new Date(`${scheduleDate}T12:20:00+07:00`).toISOString() }] },
      correctionNote:'smoke test koreksi waktu dan beberapa istirahat'
    })
  });
  const reportUpdate = await reportUpdateResponse.json();
  assert.equal(reportUpdateResponse.status, 200, `manual report correction failed: ${reportUpdate.message || ''}`);
  assert.equal(reportUpdate.report.grossDurationMinutes, 240);
  assert.equal(reportUpdate.report.breakDurationMinutes, 35);
  assert.equal(reportUpdate.report.actualDurationMinutes, 205);
  assert.equal(reportUpdate.report.segmentStartedAt, correctedStart);
  assert.equal(reportUpdate.report.breakIntervals.length, 2);
  assert.equal(reportUpdate.attendance.actualLiveMinutesOverride, 205, 'manual report correction must update the linked attendance duration');
  assert.equal(reportUpdate.attendance.breakHistory.length, 2, 'all PIC-entered rest breaks must appear in the linked attendance record');

  const invalidReportUpdateResponse = await fetch(`${baseUrl}/api/pic/live-report/update`, {
    method:'POST',
    headers:{ 'Content-Type':'application/json', Authorization:`Bearer ${login.token}` },
    body:JSON.stringify({
      reportId:reportResult.report.id,
      values:{},
      accountReports:[],
      reportPatch:{ date:scheduleDate, action:'manual-pic', segmentStartedAt:correctedStart, segmentEndedAt:correctedEnd, breakIntervals:[{ start:'10:15', end:'10:45' }, { start:'10:30', end:'10:50' }] }
    })
  });
  assert.equal(invalidReportUpdateResponse.status, 400, 'overlapping rest intervals must be rejected');

  const stateResponse = await fetch(`${baseUrl}/api/state`, { headers: { Authorization: `Bearer ${login.token}` } });
  const stateResult = await stateResponse.json();
  assert.equal(stateResponse.status, 200);
  assert.ok((stateResult.state?.schedules || []).some(schedule => schedule.id === scheduleResult.schedule.id));
  assert.ok((stateResult.state?.liveReports || []).some(report => report.reportRequestId === `smoke-report-${process.pid}` && report.actualDurationMinutes === 205), 'corrected report and net duration must be visible on the next state read');

  const persisted = JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8'));
  assert.ok((persisted.schedules || []).some(schedule => schedule.id === scheduleResult.schedule.id), 'schedule must be written to the persistent state file');
  assert.ok((persisted.liveReports || []).some(report => report.reportRequestId === `smoke-report-${process.pid}`), 'saved report must be written to the persistent state file');
});

test('shared Host live: individual break, rejoin, segment exit allocation, and final close', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ciomy-team-live-smoke-'));
  const port = await availablePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const fixturePath = path.join(dataDir, 'default-state.json');
  const fixture = makeCredentialFreeFixture();
  const hosts = (fixture.hosts || []).filter(host => host.accountStatus === 'Aktif').slice(0, 2);
  const activeStudios = (fixture.studios || []).filter(item => item.status !== 'Nonaktif');
  const studio = activeStudios[0]?.name;
  const secondStudio = activeStudios.find(item => item.name !== studio)?.name;
  const liveAccount = (fixture.liveAccounts || []).find(item => item.status === 'Aktif' && item.studio === studio);
  const secondLiveAccount = (fixture.liveAccounts || []).find(item => item.status === 'Aktif' && item.studio === secondStudio);
  assert.equal(hosts.length, 2, 'fixture needs two active Hosts');
  assert.ok(studio && liveAccount?.id && secondStudio && secondLiveAccount?.id, 'fixture needs active accounts in two studios');

  const dateParts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const dateValues = Object.fromEntries(dateParts.map(part => [part.type, part.value]));
  const today = `${dateValues.year}-${dateValues.month}-${dateValues.day}`;
  const scheduleId = `team-live-smoke-${process.pid}`;
  const representativeScheduleId = `${scheduleId}-representative`;
  const repairScheduleId = `${scheduleId}-pic-repair`;
  const schedule = {
    id: scheduleId, date: today, hostId: hosts[0].id, hostIds: hosts.map(host => host.id), primaryHostId: hosts[0].id,
    scheduleType: 'team', assignmentType: 'team', teamId: scheduleId, reportDelegateHostId: hosts[0].id,
    studio, start: '00:00', end: '23:59', breakMode: 'Tanpa istirahat'
  };
  const representativeSchedule = {
    ...schedule, id: representativeScheduleId, teamId: representativeScheduleId,
    studio: secondStudio, start: '12:00', end: '23:59'
  };
  const repairSchedule = {
    ...schedule, id: repairScheduleId, teamId: repairScheduleId,
    start: '13:00', end: '23:59'
  };
  const password = 'temporary-team-live-smoke-password';
  for (const [index, host] of hosts.entries()) {
    const username = `team-live-smoke-${index}-${process.pid}`;
    const email = `team-live-smoke-${index}-${process.pid}@example.test`;
    const salt = crypto.randomBytes(16).toString('hex');
    host.username = username;
    host.email = email;
    host.passwordHash = `scrypt$${salt}$${crypto.scryptSync(password, salt, 64).toString('hex')}`;
    host.passwordConfigured = true;
  }
  fixture.schedules = (fixture.schedules || []).filter(item => !hosts.some(host => (item.hostIds || [item.hostId]).includes(host.id)) || item.date !== today);
  fixture.schedules.push(schedule, representativeSchedule, repairSchedule);
  fixture.presenceRecords = (fixture.presenceRecords || []).filter(item => !hosts.some(host => host.id === item.hostId) || item.date !== today);
  fixture.attendance = (fixture.attendance || []).filter(item => !hosts.some(host => host.id === item.hostId) || item.date !== today);
  fixture.liveSessions = fixture.liveSessions || {};
  fixture.liveSessions[studio] = { active: false, reserved: false, status: 'Tidak Aktif', studio, accounts: [], segmentBaseline: {}, segmentOrderBaseline: {} };
  fixture.liveSessions[secondStudio] = { active: false, reserved: false, status: 'Tidak Aktif', studio: secondStudio, accounts: [], segmentBaseline: {}, segmentOrderBaseline: {} };
  fs.writeFileSync(fixturePath, JSON.stringify(fixture));

  let output = '';
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, NODE_ENV: 'test', CIOMY_TEST_MODE: '1', CIOMY_PRODUCTION: 'false', CIOMY_DATA_DIR: dataDir, CIOMY_DISABLE_SCHEDULED_BACKUP: 'true', CIOMY_CRON_SECRET: '', PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', chunk => { output += chunk.toString(); });
  child.stderr.on('data', chunk => { output += chunk.toString(); });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([new Promise(resolve => child.once('exit', resolve)), new Promise(resolve => setTimeout(resolve, 3000))]);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  await waitForServer(baseUrl, child, () => output);

  const post = async (pathname, token, body) => {
    const response = await fetch(`${baseUrl}${pathname}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    const result = await response.json();
    assert.equal(response.status, 200, `${pathname} failed: ${result.message || ''}`);
    assert.equal(result.ok, true, `${pathname} must return ok`);
    return result;
  };
  const getState = async token => {
    const response = await fetch(`${baseUrl}/api/state`, { headers: { Authorization: `Bearer ${token}` } });
    const result = await response.json();
    assert.equal(response.status, 200, `state fetch failed: ${result.message || ''}`);
    return result.state;
  };
  const login = async (role, username) => {
    const response = await fetch(`${baseUrl}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role, username, password }) });
    const result = await response.json();
    assert.equal(response.status, 200, `${role} login failed: ${result.message || ''}`);
    assert.ok(result.token, `${role} login must return a token`);
    return result.token;
  };
  const picToken = await login('PIC', `team-live-pic-${process.pid}`);
  const hostTokens = await Promise.all(hosts.map(host => login('HOST', host.username)));
  const presenceBody = {
    confirmed: true, selfie: TEST_IMAGE,
    location: { latitude: -6.2, longitude: 106.8, accuracy: 12, verifiedAt: new Date().toISOString() }
  };
  for (const token of hostTokens) await post('/api/host/presence', token, presenceBody);
  const firstCheckin = await post('/api/host/live-checkin', hostTokens[0], { scheduleId, selectedAccountIds: [liveAccount.id], confirmed: true });
  const started = await post('/api/host/live-start', hostTokens[0], { attendanceId: firstCheckin.attendance.id });
  assert.equal(started.ok, true);
  const secondCheckin = await post('/api/host/live-checkin', hostTokens[1], { scheduleId, selectedAccountIds: [liveAccount.id], confirmed: true });
  assert.equal(secondCheckin.coHostMode, true, 'the second Host must link to the active team studio');

  const breakResult = await post('/api/live/team-member-break', hostTokens[0], { studio, durationMinutes: 60 });
  assert.ok(breakResult.breakUntil, 'team break must return its expected end time');
  let state = await getState(picToken);
  let live = state.liveSessions[studio];
  let hostAttendance = hostId => state.attendance.find(item => item.scheduleId === scheduleId && item.hostId === hostId);
  assert.equal(live.active, true, 'one Host resting must not stop the studio');
  assert.deepEqual(live.activeHostIds, [hosts[1].id], 'the other Host remains live');
  assert.deepEqual(live.restingHostIds, [hosts[0].id], 'the resting Host is excluded from active status');
  assert.equal(hostAttendance(hosts[0].id).status, 'Istirahat');
  assert.equal(hostAttendance(hosts[0].id).activeBreak.reportRequired, false, 'no-report rejoin break must not request a report');

  await post('/api/live/resume', hostTokens[0], { studio });
  state = await getState(picToken);
  live = state.liveSessions[studio];
  hostAttendance = hostId => state.attendance.find(item => item.scheduleId === scheduleId && item.hostId === hostId);
  assert.deepEqual(new Set(live.activeHostIds), new Set(hosts.map(host => host.id)), 'ending the break restores both Host profiles to the active studio');
  assert.equal(hostAttendance(hosts[0].id).status, 'Live');

  const reportValues = reportSettings => {
    const values = {};
    for (const field of reportSettings || []) {
      if (field.source === 'accountMetric' || !field.required) continue;
      values[field.id] = field.type === 'image' ? TEST_IMAGE : '1';
    }
    const ctr = (reportSettings || []).find(field => /ctr/i.test(`${field.id} ${field.label || ''}`) && field.source !== 'accountMetric');
    if (ctr) values[ctr.id] = '4.5';
    return values;
  };
  const fieldSnapshot = state.reportSettings || [];
  const values = reportValues(fieldSnapshot);
  const segmentExit = await post('/api/live/report', hostTokens[0], {
    studio, action: 'team-exit', reportRequestId: `team-exit-${process.pid}`,
    fieldSnapshot, values,
    accountSnapshots: [{ accountId: liveAccount.id, cumulativeGmv: 6000000, cumulativeOrders: 60, liveTurnedOff: false }]
  });
  assert.equal(segmentExit.action, 'team-exit', 'the Host can submit a complete segment report and leave the team session');
  state = await getState(picToken);
  live = state.liveSessions[studio];
  hostAttendance = hostId => state.attendance.find(item => item.scheduleId === scheduleId && item.hostId === hostId);
  assert.equal(live.active, true, 'the studio remains live after a Host submits a segment report and exits');
  assert.deepEqual(live.participatingHostIds, [hosts[1].id]);
  assert.equal(hostAttendance(hosts[0].id).status, 'Selesai');
  assert.equal(hostAttendance(hosts[0].id).actualGmv, 3000000);
  assert.equal(hostAttendance(hosts[1].id).actualGmv, 3000000);
  assert.equal(hostAttendance(hosts[0].id).actualOrders, 30);
  assert.equal(hostAttendance(hosts[1].id).actualOrders, 30);
  const deletedWhileLive = await post('/api/pic/live-report/delete', picToken, { id: segmentExit.reportId });
  assert.equal(deletedWhileLive.ok, true, 'PIC can delete an exited Host report while the co-host session is still live');
  state = await getState(picToken);
  live = state.liveSessions[studio];
  assert.equal(live.active, true, 'deleting a report must preserve the active co-host session');
  assert.equal(live.baselineSourceReportId, '', 'deleting the referenced report must clear only the session reference');
  assert.ok(!state.liveReports.some(report => report.id === segmentExit.reportId), 'deleted Host report must disappear from canonical report data');
  assert.equal(hostAttendance(hosts[0].id).actualGmv, 0, 'deleting a shared report must remove its GMV from each co-host attendance total');
  assert.equal(hostAttendance(hosts[1].id).actualGmv, 0, 'deleting a shared report must recalculate the remaining co-host attendance total');
  assert.equal(hostAttendance(hosts[0].id).actualOrders, 0, 'deleting a shared report must remove its orders from each co-host attendance total');
  assert.equal(hostAttendance(hosts[1].id).actualOrders, 0, 'deleting a shared report must recalculate the remaining co-host order total');

  const finalReport = await post('/api/live/report', hostTokens[1], {
    studio, action: 'finish', reportRequestId: `team-finish-${process.pid}`,
    fieldSnapshot, values,
    accountSnapshots: [{ accountId: liveAccount.id, cumulativeGmv: 8000000, cumulativeOrders: 80, liveTurnedOff: true }]
  });
  assert.equal(finalReport.action, 'finish', 'the remaining Host can submit the final report');
  state = await getState(picToken);
  live = state.liveSessions[studio];
  hostAttendance = hostId => state.attendance.find(item => item.scheduleId === scheduleId && item.hostId === hostId);
  assert.equal(live.active, false, 'the final report closes the shared studio session');
  assert.equal(hostAttendance(hosts[0].id).status, 'Selesai');
  assert.equal(hostAttendance(hosts[1].id).status, 'Selesai');
  assert.equal(hostAttendance(hosts[0].id).actualGmv, 0, 'deleted report GMV must not return when the remaining Host finishes the session');
  assert.equal(hostAttendance(hosts[1].id).actualGmv, 2000000, 'the remaining Host receives the solo final segment after the deleted report baseline');
  assert.equal(hostAttendance(hosts[0].id).actualOrders, 0, 'deleted report orders must not return on session completion');
  assert.equal(hostAttendance(hosts[1].id).actualOrders, 20, 'the remaining Host receives only final-segment orders after deletion');
  const reports = state.liveReports.filter(report => report.scheduleId === scheduleId);
  assert.equal(reports.length, 1, 'the server keeps the final report and does not restore the deleted shared report');
  assert.equal(reports.some(report => report.action === 'team-exit'), false);
  assert.equal(reports.find(report => report.action === 'finish').hostContributionGmv, 2000000);
  assert.equal(reports.find(report => report.action === 'finish').hostContributionOrders, 20);
  const ctr = (fieldSnapshot || []).find(field => /ctr/i.test(`${field.id} ${field.label || ''}`) && field.source !== 'accountMetric');
  if (ctr) assert.equal(reports.find(report => report.action === 'finish').values[ctr.id], '4.5', 'the final shared-session report must preserve the full CTR value');

  /* A separate shared session verifies the scheduled-delegate rule does not
     prevent another active Host from filing the final report for both Hosts. */
  const representativeFirstCheckin = await post('/api/host/live-checkin', hostTokens[0], { scheduleId: representativeScheduleId, selectedAccountIds: [secondLiveAccount.id], confirmed: true });
  await post('/api/host/live-start', hostTokens[0], { attendanceId: representativeFirstCheckin.attendance.id });
  const representativeSecondCheckin = await post('/api/host/live-checkin', hostTokens[1], { scheduleId: representativeScheduleId, selectedAccountIds: [secondLiveAccount.id], confirmed: true });
  assert.equal(representativeSecondCheckin.coHostMode, true);
  const representativeFinal = await post('/api/live/report', hostTokens[1], {
    studio: secondStudio, action: 'finish', reportRequestId: `team-representative-finish-${process.pid}`,
    fieldSnapshot, values,
    accountSnapshots: [{ accountId: secondLiveAccount.id, cumulativeGmv: 10000000, cumulativeOrders: 80, liveTurnedOff: true }]
  });
  assert.equal(representativeFinal.action, 'finish');
  state = await getState(picToken);
  assert.equal(state.liveSessions[secondStudio].active, false, 'one representative final report turns the shared studio session off');
  const representativeAttendances = state.attendance.filter(item => item.scheduleId === representativeScheduleId);
  assert.equal(representativeAttendances.length, 2);
  assert.ok(representativeAttendances.every(item => item.status === 'Selesai'), 'the other Host must also finish without filing another report');
  assert.ok(representativeAttendances.every(item => item.actualGmv === 5000000), 'the final shared GMV is split evenly');
  assert.ok(representativeAttendances.every(item => item.actualOrders === 40), 'the final shared orders are split evenly');
  const representativeReports = state.liveReports.filter(report => report.scheduleId === representativeScheduleId);
  assert.equal(representativeReports.length, 1, 'representative submission creates one canonical report');
  assert.equal(representativeReports[0].hostId, hosts[1].id, 'the report records the Host who actually submitted it');
  assert.deepEqual(new Set(representativeReports[0].hostIds), new Set(hosts.map(host => host.id)));
  assert.equal(representativeReports[0].hostContributionGmv, 10000000);
  assert.equal(representativeReports[0].hostContributionOrders, 80);

  /* PIC repair must close every still-participating Host and preserve one
     canonical shared report when a platform session was already turned off. */
  const repairFirstCheckin = await post('/api/host/live-checkin', hostTokens[0], { scheduleId: repairScheduleId, selectedAccountIds: [liveAccount.id], confirmed: true });
  await post('/api/host/live-start', hostTokens[0], { attendanceId: repairFirstCheckin.attendance.id });
  const repairSecondCheckin = await post('/api/host/live-checkin', hostTokens[1], { scheduleId: repairScheduleId, selectedAccountIds: [liveAccount.id], confirmed: true });
  assert.equal(repairSecondCheckin.coHostMode, true);
  const repairResponse = await post('/api/pic/studio-control', picToken, {
    studio, action: 'repair-live-off', note: 'Platform live sudah dimatikan.',
    accountSnapshots: [{ accountId: liveAccount.id, cumulativeGmv: 8000000, cumulativeOrders: 80, liveTurnedOff: true }]
  });
  assert.ok(repairResponse.reportId, 'PIC repair must save the corrected report');
  state = await getState(picToken);
  assert.equal(state.liveSessions[studio].active, false, 'PIC repair must turn off the active studio session');
  const repairedAttendances = state.attendance.filter(item => item.scheduleId === repairScheduleId);
  assert.equal(repairedAttendances.length, 2);
  assert.ok(repairedAttendances.every(item => item.status === 'Selesai'), 'PIC repair must close both participating Host attendance records');
  assert.ok(repairedAttendances.every(item => item.actualGmv === 4000000), 'PIC repair must split the corrected GMV across both Hosts');
  assert.ok(repairedAttendances.every(item => item.actualOrders === 40), 'PIC repair must split the corrected orders across both Hosts');
  const repairedReports = state.liveReports.filter(report => report.scheduleId === repairScheduleId);
  assert.equal(repairedReports.length, 1, 'PIC repair must keep one canonical shared report');
  assert.deepEqual(new Set(repairedReports[0].hostIds), new Set(hosts.map(host => host.id)));
  assert.equal(repairedReports[0].hostContributionGmv, 8000000);
  assert.equal(repairedReports[0].hostContributionOrders, 80);
});

test('Hostinger production entrypoint: HTTPS proxy detection and production login', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ciomy-hostinger-production-smoke-'));
  const port = await availablePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const fixture = makeCredentialFreeFixture();
  fixture.migrations = { ...(fixture.migrations || {}), dataReset: { version: 'v19.37-reset-1' } };
  const password = 'temporary-production-smoke-password';
  const salt = 'ciomy-production-smoke-salt';
  const passwordHash = `scrypt$${salt}$${crypto.scryptSync(password, salt, 64).toString('hex')}`;
  fixture.picProfiles = [{ id: 'pic-production-smoke', name: 'Smoke PIC', username: 'production-smoke-pic', passwordHash, status: 'Aktif' }];
  fs.writeFileSync(path.join(dataDir, 'default-state.json'), JSON.stringify(fixture));
  fs.writeFileSync(path.join(dataDir, 'state.json'), JSON.stringify(fixture));

  let output = '';
  const child = spawn(process.execPath, [path.join(ROOT, 'deployment', 'start.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      CIOMY_TEST_MODE: '',
      CIOMY_TRIAL_MODE: '',
      CIOMY_PRODUCTION: 'true',
      CIOMY_ONLINE_ONLY: 'true',
      CIOMY_TRUST_PROXY: 'true',
      CIOMY_DATA_DIR: dataDir,
      CIOMY_RESET_BACKUP_DIR: path.join(dataDir, 'backups'),
      CIOMY_DISABLE_SCHEDULED_BACKUP: 'true',
      CIOMY_CRON_SECRET: 'temporary-production-smoke-cron-secret-value',
      PORT: String(port)
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', chunk => { output += chunk.toString(); });
  child.stderr.on('data', chunk => { output += chunk.toString(); });

  t.after(async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([
        new Promise(resolve => child.once('exit', resolve)),
        new Promise(resolve => setTimeout(resolve, 3000))
      ]);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  await waitForServer(baseUrl, child, () => output);
  const healthResponse = await fetch(`${baseUrl}/api/health`, { headers: { 'x-forwarded-proto': 'https' } });
  const health = await healthResponse.json();
  assert.equal(healthResponse.status, 200);
  assert.equal(health.onlineOnly, true);
  assert.equal(health.secure, true, 'trusted Hostinger HTTPS proxy header must be recognized');

  const loginBody = JSON.stringify({ role: 'PIC', username: 'production-smoke-pic', password });
  const insecureLogin = await fetch(`${baseUrl}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: loginBody });
  assert.equal(insecureLogin.status, 426, 'production login must reject requests without an HTTPS proxy signal');

  const secureLoginResponse = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-forwarded-proto': 'https' },
    body: loginBody
  });
  const secureLogin = await secureLoginResponse.json();
  assert.equal(secureLoginResponse.status, 200, `production login through trusted HTTPS proxy failed: ${secureLogin.message || ''}`);
  assert.equal(secureLogin.ok, true);
  assert.ok(secureLogin.token);
});

test('Hostinger direct server.js entrypoint keeps production state outside the deploy folder', async t => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ciomy-hostinger-direct-entry-'));
  const port = await availablePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  let output = '';
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      CIOMY_TEST_MODE: '',
      CIOMY_TRIAL_MODE: '',
      CIOMY_PRODUCTION: 'true',
      CIOMY_ONLINE_ONLY: 'true',
      CIOMY_TRUST_PROXY: 'true',
      CIOMY_DATA_DIR: '',
      CIOMY_RESET_BACKUP_DIR: path.join(homeDir, '.ciomy-live-operations', 'backups'),
      CIOMY_DISABLE_SCHEDULED_BACKUP: 'true',
      CIOMY_CRON_SECRET: 'temporary-direct-entry-cron-secret-value',
      PORT: String(port),
      HOME: homeDir
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', chunk => { output += chunk.toString(); });
  child.stderr.on('data', chunk => { output += chunk.toString(); });

  t.after(async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([
        new Promise(resolve => child.once('exit', resolve)),
        new Promise(resolve => setTimeout(resolve, 3000))
      ]);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    fs.rmSync(homeDir, { recursive: true, force: true });
  });

  await waitForServer(baseUrl, child, () => output);
  const health = await (await fetch(`${baseUrl}/api/health`, { headers: { 'x-forwarded-proto': 'https' } })).json();
  assert.equal(health.ok, true);
  assert.equal(health.persistence.driver, 'json-file');
  assert.ok(fs.existsSync(path.join(homeDir, '.ciomy-live-operations', 'data', 'state.json')),
    'direct production entrypoint must write state to the private HOME directory');
});
