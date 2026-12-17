'use strict';

const zlib = require('zlib');

function textDecode(buffer) {
  if (!Buffer.isBuffer(buffer)) return String(buffer || '');
  // Platform exports are UTF-8/UTF-8 BOM. Remove BOM when present.
  return buffer.toString('utf8').replace(/^\uFEFF/, '');
}

function xmlDecode(value) {
  return String(value || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)));
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const source = String(text || '').replace(/^\uFEFF/, '');
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n') {
      row.push(field.replace(/\r$/, ''));
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += char;
    }
  }
  if (field.length || row.length) {
    row.push(field.replace(/\r$/, ''));
    rows.push(row);
  }
  return rows;
}

function findEndOfCentralDirectory(buffer) {
  const signature = 0x06054b50;
  const start = Math.max(0, buffer.length - 65557);
  for (let offset = buffer.length - 22; offset >= start; offset -= 1) {
    if (buffer.readUInt32LE(offset) === signature) return offset;
  }
  throw new Error('File XLSX tidak valid: struktur ZIP tidak ditemukan.');
}

function unzipEntries(buffer) {
  const eocd = findEndOfCentralDirectory(buffer);
  const totalEntries = buffer.readUInt16LE(eocd + 10);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  const entries = new Map();
  let cursor = centralOffset;
  for (let index = 0; index < totalEntries; index += 1) {
    if (buffer.readUInt32LE(cursor) !== 0x02014b50) throw new Error('File XLSX rusak pada central directory.');
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const fileNameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42);
    const fileName = buffer.subarray(cursor + 46, cursor + 46 + fileNameLength).toString('utf8');
    if (buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) throw new Error('File XLSX rusak pada local header.');
    const localNameLength = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataOffset = localHeaderOffset + 30 + localNameLength + localExtraLength;
    const compressed = buffer.subarray(dataOffset, dataOffset + compressedSize);
    let content;
    if (method === 0) content = Buffer.from(compressed);
    else if (method === 8) content = zlib.inflateRawSync(compressed);
    else throw new Error(`Metode kompresi XLSX ${method} belum didukung.`);
    if (uncompressedSize && content.length !== uncompressedSize) {
      // Some exporters use descriptors; content can still be valid. Do not fail solely on size mismatch.
    }
    entries.set(fileName, content);
    cursor += 46 + fileNameLength + extraLength + commentLength;
  }
  return entries;
}

function columnIndex(reference) {
  const match = String(reference || '').match(/^([A-Z]+)/i);
  if (!match) return 0;
  return match[1].toUpperCase().split('').reduce((value, letter) => value * 26 + letter.charCodeAt(0) - 64, 0) - 1;
}

function parseSharedStrings(xml) {
  const values = [];
  for (const match of String(xml || '').matchAll(/<(?:[A-Za-z_][\w.-]*:)?si(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?si>/g)) {
    const parts = [...match[1].matchAll(/<(?:[A-Za-z_][\w.-]*:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?t>/g)].map(item => xmlDecode(item[1]));
    values.push(parts.join(''));
  }
  return values;
}

function parseWorksheet(xml, sharedStrings) {
  const rows = [];
  const rowPattern = /<(?:[A-Za-z_][\w.-]*:)?row\b([^>]*?)(?:\/\s*>|>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?row>)/g;
  for (const rowMatch of String(xml || '').matchAll(rowPattern)) {
    const rowBody = rowMatch[2] || '';
    const cells = [];
    let maxColumn = -1;
    const cellPattern = /<(?:[A-Za-z_][\w.-]*:)?c\b([^>]*?)(?:\/\s*>|>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?c>)/g;
    for (const cellMatch of rowBody.matchAll(cellPattern)) {
      const attrs = cellMatch[1] || '';
      const body = cellMatch[2] || '';
      const ref = /\br="([^"]+)"/.exec(attrs)?.[1] || '';
      const type = /\bt="([^"]+)"/.exec(attrs)?.[1] || '';
      const index = columnIndex(ref);
      let value = '';
      if (type === 'inlineStr') {
        value = [...body.matchAll(/<(?:[A-Za-z_][\w.-]*:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?t>/g)].map(item => xmlDecode(item[1])).join('');
      } else {
        const raw = /<(?:[A-Za-z_][\w.-]*:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?v>/.exec(body)?.[1] ?? '';
        if (type === 's') value = sharedStrings[Number(raw)] ?? '';
        else if (type === 'b') value = raw === '1';
        else value = xmlDecode(raw);
      }
      cells[index] = value;
      if (index > maxColumn) maxColumn = index;
    }
    if (maxColumn >= 0) {
      for (let index = 0; index <= maxColumn; index += 1) if (cells[index] == null) cells[index] = '';
      rows.push(cells);
    }
  }
  return rows;
}

function parseXlsxSheets(buffer) {
  const entries = unzipEntries(buffer);
  const sharedStrings = entries.has('xl/sharedStrings.xml') ? parseSharedStrings(textDecode(entries.get('xl/sharedStrings.xml'))) : [];
  const sheetPaths = [...entries.keys()]
    .filter(name => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name))
    .sort((a, b) => Number(/sheet(\d+)/i.exec(a)?.[1] || 0) - Number(/sheet(\d+)/i.exec(b)?.[1] || 0));
  if (!sheetPaths.length) throw new Error('Sheet data tidak ditemukan di file XLSX.');
  return sheetPaths.map((sheetPath, index) => ({
    name: `Sheet ${index + 1}`,
    path: sheetPath,
    rows: parseWorksheet(textDecode(entries.get(sheetPath)), sharedStrings)
  }));
}

function parseXlsx(buffer) {
  return parseXlsxSheets(buffer)[0].rows;
}

function numeric(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  let text = String(value ?? '').trim();
  if (!text || text === '-') return 0;
  text = text.replace(/Rp/gi, '').replace(/\s/g, '');
  const hasPercent = text.endsWith('%');
  text = text.replace(/%$/, '');
  if (text.includes(',')) text = text.replace(/\./g, '').replace(',', '.');
  else if (/^[-+]?\d{1,3}(\.\d{3})+$/.test(text)) text = text.replace(/\./g, '');
  const result = Number(text);
  return Number.isFinite(result) ? result : 0;
}

function integer(value) {
  return Math.max(0, Math.trunc(numeric(value)));
}

function percentage(value) {
  return Math.max(0, numeric(value));
}

function durationSeconds(value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (!text || text === '-') return 0;
  let total = 0;
  const matches = [...text.matchAll(/(\d+)\s*(j|h|m|d|s)/g)];
  for (const [, raw, unit] of matches) {
    const amount = Number(raw);
    if (unit === 'j' || unit === 'h') total += amount * 3600;
    else if (unit === 'm') total += amount * 60;
    else total += amount;
  }
  return total;
}

function periodLabel(month) {
  const [year, rawMonth] = String(month || '').split('-').map(Number);
  if (!year || !rawMonth) return String(month || '-');
  return new Intl.DateTimeFormat('id-ID', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(year, rawMonth - 1, 1)));
}

function weightedAverage(records, valueKey, weightKey) {
  const totalWeight = records.reduce((sum, item) => sum + Math.max(0, Number(item[weightKey]) || 0), 0);
  if (!totalWeight) return records.length ? records.reduce((sum, item) => sum + (Number(item[valueKey]) || 0), 0) / records.length : 0;
  return records.reduce((sum, item) => sum + (Number(item[valueKey]) || 0) * Math.max(0, Number(item[weightKey]) || 0), 0) / totalWeight;
}

function parseTikTok(rows, month) {
  const headerIndex = rows.findIndex(row => row.some(cell => String(cell || '').trim() === 'Waktu') && row.some(cell => /GMV dari LIVE/i.test(String(cell || ''))));
  if (headerIndex < 0) throw new Error('Format TikTok tidak dikenali. Kolom Waktu dan GMV dari LIVE tidak ditemukan.');
  const records = [];
  for (const row of rows.slice(headerIndex + 1)) {
    const date = String(row[0] || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    records.push({
      date,
      gmv: integer(row[1]),
      directGmv: integer(row[2]),
      indirectGmv: integer(row[3]),
      gpm: integer(row[4]),
      broadcasts: integer(row[5]),
      convertingBroadcasts: integer(row[6]),
      productsSold: integer(row[7]),
      directProductsSold: integer(row[8]),
      indirectProductsSold: integer(row[9]),
      orders: integer(row[10]),
      directOrders: integer(row[11]),
      indirectOrders: integer(row[12]),
      buyers: integer(row[13]),
      ctr: percentage(row[14]),
      conversionRate: percentage(row[15]),
      views: integer(row[16]),
      avgWatchSeconds: numeric(row[17])
    });
  }
  if (!records.length) throw new Error('Tidak ada baris data harian TikTok yang dapat dibaca.');
  const sum = key => records.reduce((total, item) => total + (Number(item[key]) || 0), 0);
  const summary = {
    gmv: sum('gmv'), directGmv: sum('directGmv'), indirectGmv: sum('indirectGmv'),
    broadcasts: sum('broadcasts'), liveCount: sum('broadcasts'), convertingBroadcasts: sum('convertingBroadcasts'),
    productsSold: sum('productsSold'), orders: sum('orders'), buyers: sum('buyers'), views: sum('views'),
    ctr: weightedAverage(records, 'ctr', 'views'), conversionRate: weightedAverage(records, 'conversionRate', 'orders'),
    avgWatchSeconds: weightedAverage(records, 'avgWatchSeconds', 'views'),
    peakViewers: Math.max(...records.map(item => item.views)), durationSeconds: 0,
    likes: 0, shares: 0, comments: 0, addToCart: 0, productClicks: 0, followers: 0
  };
  summary.aov = summary.gmv / Math.max(1, summary.orders);
  summary.gmvPerBroadcast = summary.gmv / Math.max(1, summary.broadcasts);
  summary.ordersPerBroadcast = summary.orders / Math.max(1, summary.broadcasts);
  return {
    periodLabel: periodLabel(month),
    summary,
    dailyRecords: records,
    sourceBreakdown: [],
    metricLabels: {
      gmv: 'GMV dari LIVE', orders: 'Pesanan SKU teratribusi', views: 'Tayangan LIVE',
      ctr: 'Rasio klik tayang LIVE', conversionRate: 'CTOR pesanan SKU LIVE'
    }
  };
}

function findColumn(headers, label, occurrence = 1) {
  let found = 0;
  for (let index = 0; index < headers.length; index += 1) {
    if (String(headers[index] || '').trim() === label) {
      found += 1;
      if (found === occurrence) return index;
    }
  }
  return -1;
}

function valueAt(headers, values, label, occurrence = 1) {
  const index = findColumn(headers, label, occurrence);
  return index >= 0 ? values[index] : '';
}

function parseShopee(rows, month) {
  const headerIndex = rows.findIndex(row => row.some(cell => String(cell || '').trim() === 'Periode Data') && row.some(cell => /Penjualan\(Pesanan Dibuat\)/i.test(String(cell || ''))));
  if (headerIndex < 0) throw new Error('Format Shopee tidak dikenali. Kolom Periode Data tidak ditemukan.');
  const headers = rows[headerIndex];
  const values = rows.slice(headerIndex + 1).find(row => String(row[0] || '').trim()) || [];
  if (!values.length) throw new Error('Baris ringkasan Shopee tidak ditemukan.');
  const summary = {
    gmv: integer(valueAt(headers, values, 'Penjualan(Pesanan Dibuat)')),
    readyGmv: integer(valueAt(headers, values, 'Penjualan(Pesanan Siap Dikirim)')),
    newBuyerGmv: integer(valueAt(headers, values, 'Penjualan dari Pembeli Baru(Pesanan Dibuat)')),
    returningBuyerGmv: integer(valueAt(headers, values, 'Penjualan dari Pembeli Lama(Pesanan Dibuat)')),
    orders: integer(valueAt(headers, values, 'Pesanan(Pesanan Dibuat)')),
    readyOrders: integer(valueAt(headers, values, 'Pesanan(Pesanan Siap Dikirim)')),
    productsSold: integer(valueAt(headers, values, 'Produk Terjual(Pesanan Dibuat)')),
    readyProductsSold: integer(valueAt(headers, values, 'Produk Terjual(Pesanan Siap Dikirim)')),
    aov: integer(valueAt(headers, values, 'Nilai Penjualan per Pesanan(Pesanan Dibuat)')),
    liveCount: integer(valueAt(headers, values, 'Jumlah Livestream')),
    broadcasts: integer(valueAt(headers, values, 'Jumlah Livestream')),
    durationSeconds: durationSeconds(valueAt(headers, values, 'Jumlah Durasi Livestream')),
    avgBroadcastSeconds: durationSeconds(valueAt(headers, values, 'Rata-rata durasi Livestream')),
    viewers: integer(valueAt(headers, values, 'Penonton')),
    activeViewers: integer(valueAt(headers, values, 'Penonton Aktif', 1)),
    views: integer(valueAt(headers, values, 'Dilihat')),
    peakViewers: integer(valueAt(headers, values, 'Penonton Tertinggi')),
    avgWatchSeconds: durationSeconds(valueAt(headers, values, 'Rata-rata durasi ditonton')),
    liveViewRate: percentage(valueAt(headers, values, 'Rasio Live Ditonton')),
    viewerRate: percentage(valueAt(headers, values, 'Rasio Penonton Live')),
    activeViewerRate: percentage(valueAt(headers, values, 'Rasio Penonton Aktif')),
    clickRate: percentage(valueAt(headers, values, 'Persentase Klik', 1)),
    orderPerClick: percentage(valueAt(headers, values, 'Pesanan per Klik(Pesanan Dibuat)')),
    addToCart: integer(valueAt(headers, values, 'Tambah ke Keranjang')),
    rpm: integer(valueAt(headers, values, 'Penjualan per mil(Pesanan Dibuat)')),
    productViews: integer(valueAt(headers, values, 'Jumlah Produk Dilihat')),
    ctr: percentage(valueAt(headers, values, 'Persentase Klik', 2)),
    productClicks: integer(valueAt(headers, values, 'Klik Produk')),
    conversionRate: percentage(valueAt(headers, values, 'Persentase Pesanan(Pesanan Dibuat)')),
    likes: integer(valueAt(headers, values, 'Suka')),
    shares: integer(valueAt(headers, values, 'Share')),
    comments: integer(valueAt(headers, values, 'Komentar')),
    followers: integer(valueAt(headers, values, 'Pengikut Baru dari Livestream')),
    shopVouchers: integer(valueAt(headers, values, 'Voucher Toko Diklaim')),
    liveVouchers: integer(valueAt(headers, values, 'Voucher Spesial Live Diklaim')),
    coins: integer(valueAt(headers, values, 'Koin Diklaim'))
  };
  summary.gmvPerBroadcast = summary.gmv / Math.max(1, summary.broadcasts);
  summary.ordersPerBroadcast = summary.orders / Math.max(1, summary.broadcasts);
  const sourceBreakdown = [];
  for (let index = headerIndex + 2; index < rows.length - 2; index += 1) {
    const label = rows[index].map(cell => String(cell || '').trim()).find(cell => cell.startsWith('Kunjungan - Sumber Penonton -'));
    if (!label) continue;
    const sourceHeaders = rows[index + 1] || [];
    const sourceValues = rows[index + 2] || [];
    const offset = sourceHeaders.findIndex(cell => String(cell || '').trim() === 'Rasio Live Ditonton');
    if (offset < 0) continue;
    sourceBreakdown.push({
      source: label.replace('Kunjungan - Sumber Penonton -', '').trim(),
      liveViewRate: percentage(sourceValues[offset]),
      viewerRate: percentage(sourceValues[offset + 1]),
      activeViewerRate: percentage(sourceValues[offset + 2]),
      views: integer(sourceValues[offset + 3]),
      viewers: integer(sourceValues[offset + 4]),
      activeViewers: integer(sourceValues[offset + 5])
    });
  }
  return {
    periodLabel: periodLabel(month),
    summary,
    dailyRecords: [],
    sourceBreakdown,
    metricLabels: {
      gmv: 'Penjualan (Pesanan Dibuat)', orders: 'Pesanan (Pesanan Dibuat)', views: 'Dilihat',
      ctr: 'Persentase Klik Produk', conversionRate: 'Persentase Pesanan'
    }
  };
}

function parsePlatformFile({ platform, month, accountName, fileName, buffer }) {
  const resolvedPlatform = String(platform || '').trim();
  const resolvedMonth = String(month || '').trim();
  const resolvedAccount = String(accountName || '').trim();
  const resolvedName = String(fileName || '').trim();
  if (!['TikTok', 'Shopee'].includes(resolvedPlatform)) throw new Error('Platform harus TikTok atau Shopee.');
  if (!/^\d{4}-\d{2}$/.test(resolvedMonth)) throw new Error('Bulan data wajib dipilih.');
  if (!resolvedAccount) throw new Error('Nama akun platform wajib diisi.');
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error('File upload kosong.');
  const extension = resolvedName.toLowerCase().split('.').pop();
  let rows;
  if (extension === 'csv') rows = parseCsv(textDecode(buffer));
  else if (extension === 'xlsx') rows = parseXlsx(buffer);
  else throw new Error('Format file harus .xlsx atau .csv.');
  const parsed = resolvedPlatform === 'TikTok' ? parseTikTok(rows, resolvedMonth) : parseShopee(rows, resolvedMonth);
  return {
    month: resolvedMonth,
    platform: resolvedPlatform,
    accountName: resolvedAccount,
    fileName: resolvedName,
    sourceFormat: extension,
    ...parsed
  };
}

module.exports = {
  parseCsv,
  parseXlsx,
  parseXlsxSheets,
  parseTikTok,
  parseShopee,
  parsePlatformFile,
  numeric,
  integer,
  percentage,
  durationSeconds
};
