'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const STATE_KEY = 'ciomy-live-operations';
const FORMAT_VERSION = 1;
const CHUNK_BYTES = 1024 * 1024;
const META_TABLE = 'ciomy_state_snapshot_meta';
const CHUNK_TABLE = 'ciomy_state_snapshot_chunks';
const PRIVATE_CONFIG_TABLE = 'ciomy_private_config';
const AUTH_SESSION_TABLE = 'ciomy_auth_sessions';
const PRIVATE_CONFIG_KEYS = new Set(['email', 'whatsapp']);

function databaseConfigFromEnv(env = process.env) {
  const names = ['DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME'];
  const supplied = names.some(name => String(env[name] || '').trim() !== '');
  if (!supplied) return null;
  const required = ['DB_HOST', 'DB_USER', 'DB_PASSWORD', 'DB_NAME'];
  const missing = required.filter(name => !String(env[name] || '').trim());
  if (missing.length) throw new Error(`Konfigurasi MySQL belum lengkap. Isi: ${missing.join(', ')}.`);
  const port = Number(env.DB_PORT || 3306);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('DB_PORT MySQL tidak valid.');
  return {
    host: String(env.DB_HOST).trim(),
    port,
    user: String(env.DB_USER).trim(),
    password: String(env.DB_PASSWORD),
    database: String(env.DB_NAME).trim(),
    waitForConnections: true,
    connectionLimit: Math.max(2, Math.min(10, Number(env.DB_CONNECTION_LIMIT) || 5)),
    queueLimit: 50,
    connectTimeout: Math.max(3000, Math.min(30000, Number(env.DB_CONNECT_TIMEOUT_MS) || 10000)),
    enableKeepAlive: true,
    charset: 'utf8mb4'
  };
}

function compressState(state) {
  const serialized = JSON.stringify(state);
  if (!serialized || typeof serialized !== 'string') throw new Error('State aplikasi tidak dapat diubah menjadi JSON.');
  return zlib.gzipSync(Buffer.from(serialized, 'utf8'), { level: zlib.constants.Z_BEST_SPEED });
}

function splitSnapshot(buffer, chunkBytes = CHUNK_BYTES) {
  if (!Buffer.isBuffer(buffer)) throw new TypeError('Snapshot MySQL harus berupa Buffer.');
  if (!Number.isInteger(chunkBytes) || chunkBytes < 1024) throw new RangeError('Ukuran potongan snapshot tidak valid.');
  const chunks = [];
  for (let offset = 0; offset < buffer.length; offset += chunkBytes) chunks.push(buffer.subarray(offset, Math.min(offset + chunkBytes, buffer.length)));
  return chunks.length ? chunks : [Buffer.alloc(0)];
}

function decodeSnapshot(chunks, { checksum, expectedChunkCount, expectedBytes } = {}) {
  if (!Array.isArray(chunks) || !chunks.length) throw new Error('Snapshot MySQL tidak memiliki potongan data.');
  if (Number.isFinite(Number(expectedChunkCount)) && chunks.length !== Number(expectedChunkCount)) throw new Error('Jumlah potongan snapshot MySQL tidak sesuai.');
  const compressed = Buffer.concat(chunks.map(chunk => Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk || '')));
  if (Number.isFinite(Number(expectedBytes)) && compressed.length !== Number(expectedBytes)) throw new Error('Ukuran snapshot MySQL tidak sesuai.');
  const actualChecksum = crypto.createHash('sha256').update(compressed).digest('hex');
  if (checksum && actualChecksum !== String(checksum)) throw new Error('Pemeriksaan integritas snapshot MySQL gagal.');
  const decoded = JSON.parse(zlib.gunzipSync(compressed).toString('utf8'));
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) throw new Error('Isi snapshot MySQL bukan state aplikasi yang valid.');
  return decoded;
}

function atomicWriteState(filePath, state) {
  const target = path.resolve(filePath);
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  const temporary = `${target}.${process.pid}.${crypto.randomBytes(5).toString('hex')}.mysql.tmp`;
  const text = JSON.stringify(state, null, 2);
  fs.writeFileSync(temporary, text, { encoding: 'utf8', mode: 0o600 });
  try {
    const fd = fs.openSync(temporary, 'r');
    try { if (process.platform !== 'win32') fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temporary, target);
    try { fs.chmodSync(target, 0o600); } catch {}
  } catch (error) {
    try { fs.rmSync(temporary, { force: true }); } catch {}
    throw error;
  }
}

function cloneJson(value) {
  if (value == null) return value;
  return JSON.parse(JSON.stringify(value));
}

function createMySqlStateStore({ env = process.env, createPool = null, logger = console } = {}) {
  let pool = null;
  let enabled = false;
  let pendingWrites = 0;
  let writeQueue = Promise.resolve();
  let latestWrite = Promise.resolve();
  let lastError = '';
  let lastCommittedAt = '';
  let privateConfigEncryptionKey = null;
  const privateConfigCache = new Map();

  const getStatus = () => ({
    enabled,
    healthy: enabled && !lastError,
    pendingWrites,
    lastCommittedAt,
    lastError: lastError ? 'Penyimpanan MySQL mengalami kendala.' : ''
  });

  const ensureSchema = async () => {
    await pool.execute(`CREATE TABLE IF NOT EXISTS ${META_TABLE} (
      state_key VARCHAR(64) NOT NULL PRIMARY KEY,
      format_version SMALLINT UNSIGNED NOT NULL,
      chunk_count INT UNSIGNED NOT NULL,
      payload_bytes BIGINT UNSIGNED NOT NULL,
      payload_sha256 CHAR(64) NOT NULL,
      updated_at_ms BIGINT UNSIGNED NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await pool.execute(`CREATE TABLE IF NOT EXISTS ${CHUNK_TABLE} (
      state_key VARCHAR(64) NOT NULL,
      chunk_index INT UNSIGNED NOT NULL,
      chunk_payload MEDIUMBLOB NOT NULL,
      PRIMARY KEY (state_key, chunk_index)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await pool.execute(`CREATE TABLE IF NOT EXISTS ${PRIVATE_CONFIG_TABLE} (
      config_key VARCHAR(32) NOT NULL PRIMARY KEY,
      nonce BINARY(12) NOT NULL,
      auth_tag BINARY(16) NOT NULL,
      ciphertext MEDIUMBLOB NOT NULL,
      updated_at_ms BIGINT UNSIGNED NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await pool.execute(`CREATE TABLE IF NOT EXISTS ${AUTH_SESSION_TABLE} (
      token_hash CHAR(64) NOT NULL PRIMARY KEY,
      payload JSON NOT NULL,
      created_at_ms BIGINT UNSIGNED NOT NULL,
      last_seen_at_ms BIGINT UNSIGNED NOT NULL,
      expires_at_ms BIGINT UNSIGNED NOT NULL,
      INDEX idx_ciomy_auth_sessions_expiry (expires_at_ms)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  };

  const saveCompressedSnapshot = async compressed => {
    const chunks = splitSnapshot(compressed);
    const checksum = crypto.createHash('sha256').update(compressed).digest('hex');
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      await connection.execute(`DELETE FROM ${CHUNK_TABLE} WHERE state_key = ?`, [STATE_KEY]);
      for (let index = 0; index < chunks.length; index += 1) {
        await connection.execute(`INSERT INTO ${CHUNK_TABLE} (state_key, chunk_index, chunk_payload) VALUES (?, ?, ?)`, [STATE_KEY, index, chunks[index]]);
      }
      await connection.execute(
        `INSERT INTO ${META_TABLE} (state_key, format_version, chunk_count, payload_bytes, payload_sha256, updated_at_ms)
         VALUES (?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE format_version = VALUES(format_version), chunk_count = VALUES(chunk_count), payload_bytes = VALUES(payload_bytes), payload_sha256 = VALUES(payload_sha256), updated_at_ms = VALUES(updated_at_ms)`,
        [STATE_KEY, FORMAT_VERSION, chunks.length, compressed.length, checksum, Date.now()]
      );
      await connection.commit();
      lastError = '';
      lastCommittedAt = new Date().toISOString();
    } catch (error) {
      try { await connection.rollback(); } catch {}
      throw error;
    } finally {
      connection.release();
    }
  };

  const persistWithRetry = async compressed => {
    let lastFailure;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await saveCompressedSnapshot(compressed);
        return;
      } catch (error) {
        lastFailure = error;
        if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
      }
    }
    throw lastFailure || new Error('Snapshot MySQL tidak berhasil disimpan.');
  };

  const encryptPrivateConfig = (configKey, value) => {
    if (!Buffer.isBuffer(privateConfigEncryptionKey) || privateConfigEncryptionKey.length !== 32) {
      throw new Error('Kunci enkripsi konfigurasi privat MySQL tidak tersedia atau tidak valid.');
    }
    const nonce = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', privateConfigEncryptionKey, nonce);
    cipher.setAAD(Buffer.from(`ciomy-private-config-v1:${configKey}`, 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(value), 'utf8')), cipher.final()]);
    return { nonce, authTag: cipher.getAuthTag(), ciphertext };
  };

  const decryptPrivateConfig = (configKey, row) => {
    if (!Buffer.isBuffer(privateConfigEncryptionKey) || privateConfigEncryptionKey.length !== 32) {
      throw new Error('Kunci enkripsi konfigurasi privat MySQL tidak tersedia atau tidak valid.');
    }
    const nonce = Buffer.from(row.nonce || []);
    const authTag = Buffer.from(row.auth_tag || []);
    const ciphertext = Buffer.from(row.ciphertext || []);
    if (nonce.length !== 12 || authTag.length !== 16 || !ciphertext.length) throw new Error(`Data konfigurasi privat MySQL (${configKey}) tidak lengkap.`);
    const decipher = crypto.createDecipheriv('aes-256-gcm', privateConfigEncryptionKey, nonce);
    decipher.setAAD(Buffer.from(`ciomy-private-config-v1:${configKey}`, 'utf8'));
    decipher.setAuthTag(authTag);
    const json = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    const value = JSON.parse(json);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Isi konfigurasi privat MySQL (${configKey}) tidak valid.`);
    return value;
  };

  const savePrivateConfigNow = async (configKey, value) => {
    const encrypted = encryptPrivateConfig(configKey, value);
    const updatedAt = Date.parse(value?.updatedAt) || Date.now();
    await pool.execute(
      `INSERT INTO ${PRIVATE_CONFIG_TABLE} (config_key, nonce, auth_tag, ciphertext, updated_at_ms)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE nonce = VALUES(nonce), auth_tag = VALUES(auth_tag), ciphertext = VALUES(ciphertext), updated_at_ms = VALUES(updated_at_ms)`,
      [configKey, encrypted.nonce, encrypted.authTag, encrypted.ciphertext, updatedAt]
    );
    lastError = '';
    lastCommittedAt = new Date().toISOString();
  };

  const savePrivateConfigWithRetry = async (configKey, value) => {
    let lastFailure;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try { await savePrivateConfigNow(configKey, value); return; }
      catch (error) {
        lastFailure = error;
        if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
      }
    }
    throw lastFailure || new Error(`Konfigurasi privat ${configKey} tidak berhasil disimpan ke MySQL.`);
  };

  const initializePrivateConfigs = async (localConfigs = {}) => {
    const [rows] = await pool.execute(`SELECT config_key, nonce, auth_tag, ciphertext, updated_at_ms FROM ${PRIVATE_CONFIG_TABLE}`);
    const rowByKey = new Map((Array.isArray(rows) ? rows : []).map(row => [String(row.config_key || ''), row]));
    const resolved = {};
    for (const configKey of PRIVATE_CONFIG_KEYS) {
      const candidate = localConfigs?.[configKey];
      const localValue = candidate && typeof candidate === 'object' && !Array.isArray(candidate) ? cloneJson(candidate) : {};
      const hasLocalValue = Object.keys(localValue).length > 0;
      const row = rowByKey.get(configKey);
      if (row) {
        const databaseValue = decryptPrivateConfig(configKey, row);
        const localUpdatedAt = Date.parse(localValue.updatedAt) || 0;
        const databaseUpdatedAt = Number(row.updated_at_ms) || 0;
        if (hasLocalValue && localUpdatedAt > databaseUpdatedAt + 1000) {
          await savePrivateConfigWithRetry(configKey, localValue);
          resolved[configKey] = localValue;
        } else resolved[configKey] = databaseValue;
      } else if (hasLocalValue) {
        await savePrivateConfigWithRetry(configKey, localValue);
        resolved[configKey] = localValue;
      } else resolved[configKey] = {};
      privateConfigCache.set(configKey, cloneJson(resolved[configKey]));
    }
    return resolved;
  };

  const enqueueWrite = (operation, label) => {
    pendingWrites += 1;
    const job = writeQueue.catch(() => {}).then(operation);
    latestWrite = job;
    writeQueue = job.catch(error => {
      lastError = String(error?.message || error || 'MySQL write failed');
      logger.error?.(`${label} gagal disimpan; salinan privat lokal tetap tersedia.`, lastError);
    }).finally(() => { pendingWrites = Math.max(0, pendingWrites - 1); });
    job.catch(() => {});
    return job;
  };

  const loadSnapshot = async () => {
    const [metaRows] = await pool.execute(
      `SELECT format_version, chunk_count, payload_bytes, payload_sha256, updated_at_ms
       FROM ${META_TABLE} WHERE state_key = ? LIMIT 1`,
      [STATE_KEY]
    );
    const meta = Array.isArray(metaRows) ? metaRows[0] : null;
    if (!meta) return null;
    if (Number(meta.format_version) !== FORMAT_VERSION) throw new Error(`Format snapshot MySQL ${meta.format_version} belum didukung.`);
    const [chunkRows] = await pool.execute(
      `SELECT chunk_index, chunk_payload FROM ${CHUNK_TABLE} WHERE state_key = ? ORDER BY chunk_index ASC`,
      [STATE_KEY]
    );
    const rows = Array.isArray(chunkRows) ? chunkRows : [];
    for (let index = 0; index < rows.length; index += 1) {
      if (Number(rows[index].chunk_index) !== index) throw new Error('Urutan potongan snapshot MySQL tidak valid.');
    }
    const state = decodeSnapshot(rows.map(row => row.chunk_payload), {
      checksum: meta.payload_sha256,
      expectedChunkCount: meta.chunk_count,
      expectedBytes: meta.payload_bytes
    });
    return { state, updatedAtMs: Number(meta.updated_at_ms) || 0 };
  };

  const initialize = async ({
    initialState,
    stateFile,
    localStateExistsAtStart = true,
    localStateMtimeMs = null,
    privateConfigs = {},
    privateConfigEncryptionKey: encryptionKey = null
  } = {}) => {
    const config = databaseConfigFromEnv(env);
    if (!config) return { enabled: false, state: initialState, privateConfigs: cloneJson(privateConfigs) || {} };
    if (encryptionKey != null) {
      const key = Buffer.isBuffer(encryptionKey)
        ? Buffer.from(encryptionKey)
        : Buffer.from(String(encryptionKey), 'utf8');
      if (key.length !== 32) throw new Error('Kunci enkripsi konfigurasi privat MySQL harus 32 byte.');
      privateConfigEncryptionKey = key;
    }
    if (typeof createPool !== 'function') createPool = require('mysql2/promise').createPool;
    pool = createPool(config);
    try {
      await pool.execute('SELECT 1 AS connected');
      await ensureSchema();
      await pool.execute(`DELETE FROM ${AUTH_SESSION_TABLE} WHERE expires_at_ms < ?`, [Date.now()]);
      enabled = true;
      const resolvedPrivateConfigs = await initializePrivateConfigs(privateConfigs);
      const snapshot = await loadSnapshot();
      if (!snapshot) {
        await saveCompressedSnapshot(compressState(initialState));
        atomicWriteState(stateFile, initialState);
        logger.info?.('MySQL Ciomy aktif; state awal berhasil dimigrasikan ke snapshot MySQL.');
        return { enabled: true, state: initialState, privateConfigs: resolvedPrivateConfigs, migrated: true };
      }
      let localStateIsNewer = false;
      if (localStateExistsAtStart) {
        try {
          const localMtime = Number.isFinite(Number(localStateMtimeMs))
            ? Number(localStateMtimeMs)
            : fs.statSync(path.resolve(stateFile)).mtimeMs;
          localStateIsNewer = localMtime > snapshot.updatedAtMs + 1000;
        } catch { /* the MySQL copy can restore a missing local snapshot */ }
      }
      if (localStateIsNewer) {
        await saveCompressedSnapshot(compressState(initialState));
        logger.info?.('State lokal yang lebih baru berhasil disinkronkan ke snapshot MySQL.');
        return { enabled: true, state: initialState, privateConfigs: resolvedPrivateConfigs, migrated: true };
      }
      atomicWriteState(stateFile, snapshot.state);
      logger.info?.('State aplikasi dipulihkan dari snapshot MySQL Hostinger.');
      return { enabled: true, state: snapshot.state, privateConfigs: resolvedPrivateConfigs, restored: true };
    } catch (error) {
      enabled = false;
      try { await pool.end(); } catch {}
      pool = null;
      throw new Error(`Koneksi/penyimpanan MySQL Hostinger gagal: ${error.message || error}`);
    }
  };

  const enqueueState = state => {
    if (!enabled) return Promise.resolve(false);
    let compressed;
    try { compressed = compressState(state); }
    catch (error) { return Promise.reject(error); }
    return enqueueWrite(() => persistWithRetry(compressed), 'Snapshot MySQL');
  };

  const getPrivateConfig = configKey => {
    if (!PRIVATE_CONFIG_KEYS.has(String(configKey)) || !privateConfigCache.has(String(configKey))) return undefined;
    return cloneJson(privateConfigCache.get(String(configKey)));
  };

  const saveAuthSession = async (tokenHash, payload, createdAtMs, lastSeenAtMs, expiresAtMs) => {
    if (!enabled) return false;
    await pool.execute(
      `INSERT INTO ${AUTH_SESSION_TABLE} (token_hash, payload, created_at_ms, last_seen_at_ms, expires_at_ms)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE payload = VALUES(payload), last_seen_at_ms = VALUES(last_seen_at_ms), expires_at_ms = VALUES(expires_at_ms)`,
      [String(tokenHash), JSON.stringify(payload || {}), Number(createdAtMs) || Date.now(), Number(lastSeenAtMs) || Date.now(), Number(expiresAtMs) || Date.now()]
    );
    return true;
  };

  const loadAuthSession = async tokenHash => {
    if (!enabled) return null;
    const [rows] = await pool.execute(
      `SELECT payload, created_at_ms, last_seen_at_ms, expires_at_ms FROM ${AUTH_SESSION_TABLE} WHERE token_hash = ? LIMIT 1`,
      [String(tokenHash)]
    );
    const row = Array.isArray(rows) ? rows[0] : null;
    if (!row) return null;
    let payload;
    try { payload = typeof row.payload === 'string' ? JSON.parse(row.payload) : cloneJson(row.payload); }
    catch { return null; }
    return {
      payload: payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {},
      createdAtMs: Number(row.created_at_ms) || 0,
      lastSeenAtMs: Number(row.last_seen_at_ms) || 0,
      expiresAtMs: Number(row.expires_at_ms) || 0
    };
  };

  const deleteAuthSession = async tokenHash => {
    if (!enabled) return false;
    await pool.execute(`DELETE FROM ${AUTH_SESSION_TABLE} WHERE token_hash = ?`, [String(tokenHash)]);
    return true;
  };

  const enqueuePrivateConfig = (configKey, value) => {
    const key = String(configKey || '');
    if (!PRIVATE_CONFIG_KEYS.has(key)) return Promise.reject(new Error('Jenis konfigurasi privat tidak dikenal.'));
    if (!enabled) return Promise.resolve(false);
    let copy;
    try {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Isi konfigurasi privat harus berupa objek.');
      copy = cloneJson(value);
      privateConfigCache.set(key, cloneJson(copy));
    } catch (error) { return Promise.reject(error); }
    return enqueueWrite(() => savePrivateConfigWithRetry(key, copy), `Konfigurasi privat ${key}`);
  };

  const waitForWrites = () => latestWrite;
  const close = async () => {
    try { await writeQueue; } catch {}
    if (pool) { const current = pool; pool = null; enabled = false; await current.end(); }
  };

  return { initialize, enqueueState, enqueuePrivateConfig, getPrivateConfig, saveAuthSession, loadAuthSession, deleteAuthSession, waitForWrites, close, getStatus, isEnabled: () => enabled };
}

module.exports = {
  CHUNK_BYTES,
  compressState,
  createMySqlStateStore,
  databaseConfigFromEnv,
  decodeSnapshot,
  splitSnapshot
};
