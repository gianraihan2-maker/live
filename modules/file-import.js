'use strict';

// Keep Excel decompression, CSV parsing and external OCR/conversion tools off
// the HTTP thread. Only decoded input is returned. Auth, validation, calendar
// rules, persistence and realtime delivery stay in the existing server routes.
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { parsePlatformFile, parseCsv, parseXlsxSheets } = require('../platform-parser');

const timeoutMessage = 'Waktu pembacaan file habis. Coba file yang lebih kecil atau gunakan CSV/XLSX.';
const timeRemaining = () => {
  const remaining = workerData.deadline - Date.now();
  if (remaining <= 0) throw new Error(timeoutMessage);
  return remaining;
};

function decodeXmlText(value) {
  return String(value || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, decimal) => String.fromCodePoint(Number(decimal)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

function extractZipEntry(buffer, targetName) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) return null;
  const eocdSignature = 0x06054b50;
  const centralSignature = 0x02014b50;
  const localSignature = 0x04034b50;
  let eocd = -1;
  for (let offset = buffer.length - 22; offset >= Math.max(0, buffer.length - 22 - 65535); offset -= 1) {
    if (buffer.readUInt32LE(offset) === eocdSignature) { eocd = offset; break; }
  }
  if (eocd < 0) return null;
  const centralSize = buffer.readUInt32LE(eocd + 12);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  let cursor = centralOffset;
  const end = centralOffset + centralSize;
  while (cursor + 46 <= end && cursor + 46 <= buffer.length) {
    if (buffer.readUInt32LE(cursor) !== centralSignature) break;
    const compression = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const fileNameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const fileName = buffer.subarray(cursor + 46, cursor + 46 + fileNameLength).toString('utf8');
    if (fileName === targetName) {
      if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== localSignature) return null;
      const localNameLength = buffer.readUInt16LE(localOffset + 26);
      const localExtraLength = buffer.readUInt16LE(localOffset + 28);
      const dataStart = localOffset + 30 + localNameLength + localExtraLength;
      const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
      if (compression === 0) return compressed;
      if (compression === 8) {
        try { return zlib.inflateRawSync(compressed); } catch { return null; }
      }
      return null;
    }
    cursor += 46 + fileNameLength + extraLength + commentLength;
  }
  return null;
}

function parseScheduleTextRows(text) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n').map(line => line.trim()).filter(Boolean);
  return lines.map(line => {
    const delimiter = line.includes('\t') ? '\t' : line.includes('|') ? '|' : line.includes(';') ? ';' : ',';
    return line.split(delimiter).map(value => String(value || '').trim());
  }).filter(row => row.some(Boolean));
}

function parseWordScheduleText(buffer) {
  const documentXml = extractZipEntry(buffer, 'word/document.xml');
  if (!documentXml) throw new Error('File Word tidak valid. Gunakan .docx atau simpan Word sebagai .docx terlebih dahulu.');
  const xml = documentXml.toString('utf8');
  const text = xml
    .replace(/<w:tab\b[^>]*\/?>(?:<\/w:tab>)?/gi, '\t')
    .replace(/<w:br\b[^>]*\/?>(?:<\/w:br>)?/gi, '\n')
    .replace(/<\/w:tc\s*>/gi, '\t')
    .replace(/<\/w:tr\s*>/gi, '\n')
    .replace(/<w:t\b[^>]*>([\s\S]*?)<\/w:t\s*>/gi, (_, value) => decodeXmlText(value))
    .replace(/<[^>]+>/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!text) throw new Error('Isi Word kosong atau tidak memiliki tabel jadwal.');
  return text;
}

function runScheduleTextExtractor(command, args, buffer, extension) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ciomy-schedule-import-'));
  const tempFile = path.join(tempDir, `schedule.${extension}`);
  try {
    fs.writeFileSync(tempFile, buffer);
    const result = spawnSync(command, [...args, tempFile], { encoding: 'utf8', timeout: timeRemaining(), killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024, windowsHide: true });
    if (result.error || result.status !== 0) return '';
    return String(result.stdout || '').trim();
  } finally {
    try { fs.unlinkSync(tempFile); } catch { /* cleanup best effort */ }
    try { fs.rmdirSync(tempDir); } catch { /* cleanup best effort */ }
  }
}

function parseScheduleImageText(buffer, extension) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ciomy-schedule-ocr-'));
  const tempFile = path.join(tempDir, `schedule.${extension}`);
  try {
    fs.writeFileSync(tempFile, buffer);
    let result = spawnSync('tesseract', [tempFile, 'stdout', '-l', 'ind+eng', '--psm', '6'], { encoding: 'utf8', timeout: timeRemaining(), killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024, windowsHide: true });
    if (result.error || result.status !== 0 || !String(result.stdout || '').trim()) {
      result = spawnSync('tesseract', [tempFile, 'stdout', '-l', 'eng', '--psm', '6'], { encoding: 'utf8', timeout: timeRemaining(), killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024, windowsHide: true });
    }
    const text = String(result.stdout || '').trim();
    if (!text) throw new Error('Gambar belum dapat dibaca. Pastikan gambar tajam, lurus, dan tabel memiliki kolom tanggal, host, studio, mulai, selesai.');
    return text;
  } finally {
    try { fs.unlinkSync(tempFile); } catch { /* cleanup best effort */ }
    try { fs.rmdirSync(tempDir); } catch { /* cleanup best effort */ }
  }
}

function parseSchedulePdfText(buffer) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ciomy-schedule-pdf-'));
  const inputFile = path.join(tempDir, 'schedule.pdf');
  try {
    fs.writeFileSync(inputFile, buffer);
    const extracted = spawnSync('pdftotext', ['-layout', inputFile, '-'], { encoding:'utf8', timeout: timeRemaining(), killSignal: 'SIGKILL', maxBuffer:8 * 1024 * 1024, windowsHide:true });
    const extractedText = String(extracted.stdout || '').trim();
    if (!extracted.error && extracted.status === 0 && extractedText) return { text:extractedText, usedOcr:false };
    const imagePrefix = path.join(tempDir, 'page');
    const rendered = spawnSync('pdftoppm', ['-png', '-r', '180', '-l', '21', inputFile, imagePrefix], { encoding:'utf8', timeout: timeRemaining(), killSignal: 'SIGKILL', maxBuffer:8 * 1024 * 1024, windowsHide:true });
    if (rendered.error || rendered.status !== 0) throw new Error('PDF belum dapat dibaca pada server ini. Gunakan PDF berbasis teks atau unggah CSV/XLSX.');
    const pages = fs.readdirSync(tempDir).filter(name => /^page-\d+\.png$/i.test(name)).sort((a,b) => Number(a.match(/\d+/)?.[0] || 0) - Number(b.match(/\d+/)?.[0] || 0));
    if (!pages.length) throw new Error('Halaman PDF tidak dapat dirender. Coba unggah CSV atau XLSX.');
    if (pages.length > 20) throw new Error('PDF jadwal dibatasi sampai 20 halaman per unggahan.');
    const text = pages.map(name => parseScheduleImageText(fs.readFileSync(path.join(tempDir, name)), 'png')).filter(Boolean).join('\n');
    if (!text.trim()) throw new Error('Teks jadwal pada PDF tidak terbaca. Pastikan hasil pindai jelas atau gunakan XLSX/CSV.');
    return { text, usedOcr:true };
  } finally {
    try { fs.rmSync(tempDir, { recursive:true, force:true }); } catch { /* cleanup best effort */ }
  }
}

function parseLegacyXlsSheets(buffer) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ciomy-schedule-xls-'));
  const inputFile = path.join(tempDir, 'schedule.xls');
  const outputDir = path.join(tempDir, 'converted');
  fs.mkdirSync(outputDir);
  try {
    fs.writeFileSync(inputFile, buffer);
    const result = spawnSync('soffice', [`-env:UserInstallation=${pathToFileURL(path.join(tempDir, 'profile')).href}`, '--headless', '--convert-to', 'xlsx', '--outdir', outputDir, inputFile], {
      encoding: 'utf8', timeout: timeRemaining(), killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024, windowsHide: true
    });
    const outputFile = path.join(outputDir, 'schedule.xlsx');
    if (result.error || result.status !== 0 || !fs.existsSync(outputFile)) {
      throw new Error('File .xls belum dapat dikonversi. Simpan Excel sebagai .xlsx lalu upload ulang.');
    }
    return parseXlsxSheets(fs.readFileSync(outputFile));
  } finally {
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* cleanup best effort */ }
  }
}

function readScheduleSheets({ fileName, buffer }) {
  const extension=String(fileName||'').toLowerCase().split('.').pop();
  let sheets;
  let sourceType = extension;
  let pdfOcr = false;
  if(extension==='csv' || extension === 'tsv') sheets=[{name:extension.toUpperCase(),rows:extension === 'tsv' ? parseScheduleTextRows(buffer.toString('utf8')) : parseCsv(buffer.toString('utf8'))}];
  else if(extension==='xlsx') sheets=parseXlsxSheets(buffer);
  else if(extension==='xls') sheets=parseLegacyXlsSheets(buffer);
  else if (extension === 'docx') sheets=[{name:'WORD',rows:parseScheduleTextRows(parseWordScheduleText(buffer))}];
  else if (extension === 'doc') {
    const text = runScheduleTextExtractor('pandoc', ['-t', 'plain', '-o', '-'], buffer, extension);
    if (!text) throw new Error('File .doc belum dapat dibaca pada server ini. Simpan dokumen Word sebagai .docx lalu upload ulang.');
    sheets=[{name:'WORD',rows:parseScheduleTextRows(text)}];
  } else if (['png','jpg','jpeg','webp'].includes(extension)) {
    sheets=[{name:'OCR GAMBAR',rows:parseScheduleTextRows(parseScheduleImageText(buffer, extension))}];
    sourceType = 'image';
  } else if (extension === 'pdf') {
    const pdf = parseSchedulePdfText(buffer);
    sheets=[{name:pdf.usedOcr ? 'OCR PDF' : 'PDF',rows:parseScheduleTextRows(pdf.text)}];
    pdfOcr = pdf.usedOcr;
    sourceType = pdfOcr ? 'pdf-ocr' : 'pdf';
  } else throw new Error('Format jadwal harus Excel/Spreadsheet, CSV, Word (.docx/.doc), atau gambar PNG/JPG/WEBP.');
  return { sheets, sourceType };
}

// Use a single deadline for all pages, retries and child processes. Copy
// pooled Buffers only when necessary so unrelated bytes never cross threads.
function parseUploadedFile(kind, input) {
  return new Promise((resolve, reject) => {
    const buffer = input.buffer;
    const bytes = buffer.byteOffset === 0 && buffer.length === buffer.buffer.byteLength
      ? buffer : Uint8Array.from(buffer);
    const worker = new Worker(__filename, {
      workerData: { kind, input: { ...input, buffer: bytes }, deadline: Date.now() + 95000 },
      transferList: [bytes.buffer]
    });
    let finished = false;
    const finish = (error, result) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result);
    };
    const timer = setTimeout(() => {
      finish(new Error(timeoutMessage));
      void worker.terminate();
    }, 100000);
    worker.once('message', message => finish(message.error ? new Error(message.error) : null, message.result));
    worker.once('error', finish);
    worker.once('exit', () => {
      if (!finished) finish(new Error('Proses pembacaan file berhenti sebelum selesai.'));
    });
  });
}

if (!isMainThread && workerData?.input) {
  try {
    const { kind, input } = workerData;
    input.buffer = Buffer.from(input.buffer.buffer, input.buffer.byteOffset, input.buffer.byteLength);
    const result = kind === 'platform' ? parsePlatformFile(input) : readScheduleSheets(input);
    parentPort.postMessage({ result });
  } catch (error) {
    parentPort.postMessage({ error: Date.now() >= workerData.deadline ? timeoutMessage : error.message || 'File tidak dapat dibaca.' });
  }
}

module.exports = { parseUploadedFile, decodeXmlText, extractZipEntry };
