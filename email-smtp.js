'use strict';

const net = require('net');
const tls = require('tls');

function smtpError(message, response = '') {
  const error = new Error(response ? `${message}: ${response.trim()}` : message);
  error.smtpResponse = response;
  return error;
}

function createLineReader(socket) {
  let buffer = '';
  let currentLines = [];
  const responses = [];
  const waiters = [];
  let socketError = null;
  let disposed = false;

  const deliver = () => {
    while (responses.length && waiters.length) waiters.shift().resolve(responses.shift());
  };
  const consumeLine = line => {
    currentLines.push(line);
    const match = line.match(/^(\d{3})([ -])/);
    if (match && match[2] === ' ') {
      responses.push({ code: Number(match[1]), text: currentLines.join('\r\n') });
      currentLines = [];
      deliver();
    }
  };
  const onData = chunk => {
    buffer += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
    while (true) {
      const match = buffer.match(/\r?\n/);
      if (!match || match.index == null) break;
      const line = buffer.slice(0, match.index);
      buffer = buffer.slice(match.index + match[0].length);
      consumeLine(line);
    }
  };
  const onError = error => {
    socketError = error;
    while (waiters.length) waiters.shift().reject(error);
  };
  const onClose = () => {
    if (!disposed && !socketError) {
      const error = new Error('Koneksi SMTP ditutup sebelum proses selesai.');
      socketError = error;
      while (waiters.length) waiters.shift().reject(error);
    }
  };
  socket.on('data', onData);
  socket.on('error', onError);
  socket.on('close', onClose);

  const read = () => new Promise((resolve, reject) => {
    if (disposed) return reject(new Error('SMTP response reader sudah ditutup.'));
    if (socketError) return reject(socketError);
    if (responses.length) return resolve(responses.shift());
    waiters.push({ resolve, reject });
  });
  read.dispose = () => {
    disposed = true;
    socket.removeListener('data', onData);
    socket.removeListener('error', onError);
    socket.removeListener('close', onClose);
    while (waiters.length) waiters.shift().reject(new Error('SMTP response reader ditutup.'));
  };
  return read;
}

async function expectResponse(readResponse, accepted, label) {
  const response = await readResponse();
  if (!accepted.includes(response.code)) throw smtpError(label, response.text);
  return response;
}

async function writeCommand(socket, readResponse, command, accepted, label) {
  socket.write(`${command}\r\n`);
  return expectResponse(readResponse, accepted, label);
}

function dotStuff(text) {
  return String(text || '').replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
}

function encodeHeader(value) {
  const text = String(value || '');
  if (/^[\x20-\x7E]*$/.test(text)) return text;
  return `=?UTF-8?B?${Buffer.from(text, 'utf8').toString('base64')}?=`;
}

function normalizeSecurity(config) {
  const security = String(config.security || '').toLowerCase();
  if (['ssl', 'starttls', 'none'].includes(security)) return security;
  if (config.secure === true || Number(config.port) === 465) return 'ssl';
  return 'starttls';
}

function connectSocket(config) {
  const port = Number(config.port) || 587;
  const host = String(config.host || '').trim();
  const security = normalizeSecurity(config);
  const options = { host, port, servername: host, rejectUnauthorized: config.rejectUnauthorized !== false };
  return new Promise((resolve, reject) => {
    const socket = security === 'ssl' ? tls.connect(options) : net.connect({ host, port });
    const timer = setTimeout(() => socket.destroy(new Error('Timeout koneksi SMTP.')), Math.max(3000, Number(config.timeoutMs) || 15000));
    socket.once(security === 'ssl' ? 'secureConnect' : 'connect', () => { clearTimeout(timer); resolve({ socket, security }); });
    socket.once('error', error => { clearTimeout(timer); reject(error); });
  });
}

async function upgradeStartTls(socket, host, rejectUnauthorized = true) {
  return new Promise((resolve, reject) => {
    const secureSocket = tls.connect({ socket, servername: host, rejectUnauthorized });
    secureSocket.once('secureConnect', () => resolve(secureSocket));
    secureSocket.once('error', reject);
  });
}

async function sendSmtpMail(config, message) {
  if (!config || !String(config.host || '').trim()) throw new Error('SMTP host belum dikonfigurasi.');
  if (!String(config.user || '').trim() || !String(config.password || '')) throw new Error('Username/password SMTP belum dikonfigurasi.');
  if (!String(message.to || '').trim()) throw new Error('Email tujuan belum diisi.');

  let { socket, security } = await connectSocket(config);
  let readResponse = createLineReader(socket);
  const hostname = String(config.ehloName || 'ciomy-dashboard.local');
  try {
    await expectResponse(readResponse, [220], 'SMTP tidak siap');
    await writeCommand(socket, readResponse, `EHLO ${hostname}`, [250], 'EHLO ditolak');
    if (security === 'starttls') {
      await writeCommand(socket, readResponse, 'STARTTLS', [220], 'STARTTLS ditolak');
      readResponse.dispose?.();
      socket = await upgradeStartTls(socket, String(config.host), config.rejectUnauthorized !== false);
      readResponse = createLineReader(socket);
      await writeCommand(socket, readResponse, `EHLO ${hostname}`, [250], 'EHLO setelah STARTTLS ditolak');
    }

    await writeCommand(socket, readResponse, 'AUTH LOGIN', [334], 'AUTH LOGIN ditolak');
    await writeCommand(socket, readResponse, Buffer.from(String(config.user), 'utf8').toString('base64'), [334], 'Username SMTP ditolak');
    await writeCommand(socket, readResponse, Buffer.from(String(config.password), 'utf8').toString('base64'), [235], 'Password SMTP ditolak');

    const fromAddress = String(config.fromAddress || config.user).trim();
    await writeCommand(socket, readResponse, `MAIL FROM:<${fromAddress}>`, [250], 'Alamat pengirim ditolak');
    await writeCommand(socket, readResponse, `RCPT TO:<${String(message.to).trim()}>`, [250, 251], 'Alamat penerima ditolak');
    await writeCommand(socket, readResponse, 'DATA', [354], 'SMTP tidak menerima isi email');

    const fromName = String(config.fromName || 'Ciomy Live Operations').trim();
    const subject = encodeHeader(message.subject || 'Pengingat Jadwal Live Ciomy');
    const textBody = String(message.text || '');
    const htmlBody = String(message.html || '');
    const inlineAttachments = (Array.isArray(message.inlineAttachments) ? message.inlineAttachments : []).filter(item => item && item.content && item.cid);
    const messageId = `<${Date.now()}.${Math.random().toString(16).slice(2)}@ciomy-dashboard.local>`;
    const headers = [
      `From: ${encodeHeader(fromName)} <${fromAddress}>`,
      `To: <${String(message.to).trim()}>`,
      `Subject: ${subject}`,
      `Date: ${new Date().toUTCString()}`,
      'MIME-Version: 1.0',
      `Message-ID: ${messageId}`
    ];
    const boundary = prefix => `----=_Ciomy_${prefix}_${Date.now()}_${Math.random().toString(16).slice(2)}`;
    const encodeBase64Lines = content => Buffer.from(content).toString('base64').match(/.{1,76}/g)?.join('\r\n') || '';
    let mimeBody = '';
    if (htmlBody) {
      const alternativeBoundary = boundary('ALT');
      if (inlineAttachments.length) {
        const relatedBoundary = boundary('REL');
        headers.push(`Content-Type: multipart/related; boundary="${relatedBoundary}"`);
        mimeBody += `--${relatedBoundary}\r\n`;
        mimeBody += `Content-Type: multipart/alternative; boundary="${alternativeBoundary}"\r\n\r\n`;
        mimeBody += `--${alternativeBoundary}\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${textBody}\r\n`;
        mimeBody += `--${alternativeBoundary}\r\nContent-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${encodeBase64Lines(Buffer.from(htmlBody, 'utf8'))}\r\n`;
        mimeBody += `--${alternativeBoundary}--\r\n`;
        for (const attachment of inlineAttachments) {
          const contentType = String(attachment.contentType || 'application/octet-stream');
          const filename = String(attachment.filename || 'image').replace(/[\r\n"]+/g, '_');
          const cid = String(attachment.cid).replace(/[<>\r\n]+/g, '');
          mimeBody += `--${relatedBoundary}\r\nContent-Type: ${contentType}; name="${filename}"\r\nContent-Transfer-Encoding: base64\r\nContent-ID: <${cid}>\r\nContent-Disposition: inline; filename="${filename}"\r\n\r\n${encodeBase64Lines(attachment.content)}\r\n`;
        }
        mimeBody += `--${relatedBoundary}--`;
      } else {
        headers.push(`Content-Type: multipart/alternative; boundary="${alternativeBoundary}"`);
        mimeBody += `--${alternativeBoundary}\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${textBody}\r\n`;
        mimeBody += `--${alternativeBoundary}\r\nContent-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${encodeBase64Lines(Buffer.from(htmlBody, 'utf8'))}\r\n`;
        mimeBody += `--${alternativeBoundary}--`;
      }
    } else {
      headers.push('Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: 8bit');
      mimeBody = textBody;
    }
    socket.write(`${headers.join('\r\n')}\r\n\r\n${dotStuff(mimeBody)}\r\n.\r\n`);
    const dataResponse = await expectResponse(readResponse, [250], 'Email ditolak server SMTP');
    try { await writeCommand(socket, readResponse, 'QUIT', [221, 250], 'QUIT gagal'); } catch {}
    socket.end();
    return { ok: true, response: dataResponse.text };
  } catch (error) {
    try { socket.destroy(); } catch {}
    throw error;
  }
}

module.exports = { sendSmtpMail, normalizeSecurity };
