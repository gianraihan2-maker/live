(() => {
  'use strict';

  const $ = selector => document.querySelector(selector);
  const code = new URLSearchParams(location.search).get('code') || '';
  const DEVICE_KEY = 'ciomyPicQrDeviceIdV1';
  const DEVICE_LABEL_KEY = 'ciomyPicQrDeviceLabelV1';
  let summary = null;
  let clockOffsetMs = 0;
  let submitting = false;

  const createDeviceId = () => {
    if (globalThis.crypto?.randomUUID) return `ciomy-${crypto.randomUUID()}`;
    const bytes = new Uint8Array(24);
    globalThis.crypto?.getRandomValues?.(bytes);
    const random = bytes.some(Boolean) ? [...bytes].map(value => value.toString(16).padStart(2, '0')).join('') : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    return `ciomy-${random}`;
  };
  const deviceId = (() => {
    let value = localStorage.getItem(DEVICE_KEY) || '';
    if (value.length < 12) {
      value = createDeviceId();
      localStorage.setItem(DEVICE_KEY, value);
    }
    return value;
  })();
  const deviceLabel = (() => {
    let value = localStorage.getItem(DEVICE_LABEL_KEY) || '';
    if (!value) {
      const platform = navigator.userAgentData?.platform || navigator.platform || 'HP';
      const mobile = navigator.userAgentData?.mobile || /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
      value = `${mobile ? 'HP' : 'Perangkat'} ${platform}`.slice(0, 120);
      localStorage.setItem(DEVICE_LABEL_KEY, value);
    }
    return value;
  })();

  const formatTime = iso => {
    if (!iso) return '—';
    const date = new Date(iso);
    if (!Number.isFinite(date.getTime())) return '—';
    return new Intl.DateTimeFormat('id-ID', { timeZone:'Asia/Jakarta', hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23' }).format(date);
  };
  const formatDate = value => {
    const date = new Date(`${value}T12:00:00+07:00`);
    return new Intl.DateTimeFormat('id-ID', { timeZone:'Asia/Jakarta', weekday:'long', day:'numeric', month:'long', year:'numeric' }).format(date);
  };
  const formatMinutes = value => {
    const minutes = Math.max(0, Number(value) || 0);
    const hours = Math.floor(minutes / 60);
    const rest = Math.round(minutes % 60);
    if (!hours) return `${rest} menit`;
    return `${hours} jam${rest ? ` ${rest} menit` : ''}`;
  };

  const showError = message => {
    $('#clockLoading').hidden = true;
    $('#clockContent').hidden = true;
    $('#clockError').hidden = false;
    $('#clockErrorText').textContent = message || 'Periksa koneksi internet dan QR yang dipindai.';
  };

  const render = () => {
    if (!summary) return;
    $('#clockLoading').hidden = true;
    $('#clockError').hidden = true;
    $('#clockContent').hidden = false;
    $('#clockPicName').textContent = summary.picName || 'PIC';
    $('#clockDate').textContent = formatDate(summary.date);
    const avatar = $('#clockAvatar');
    avatar.textContent = (summary.picName || 'P').trim().charAt(0).toUpperCase();
    if (summary.profilePhoto) avatar.innerHTML = `<img src="${summary.profilePhoto}" alt="Foto profil PIC" />`;
    $('#clockDeviceUsage').textContent = `${summary.boundDevices || 0}/${summary.maxDevices || 1} perangkat`;

    const attendance = summary.attendance;
    const statusClass = !attendance ? '' : attendance.clockOutAt ? 'is-done' : 'is-in';
    const statusText = !attendance ? 'Belum Clock In' : attendance.clockOutAt ? 'Absensi Selesai' : 'Sudah Clock In';
    $('#clockStatus').innerHTML = `
      <span class="status-pill ${statusClass}">${statusText}</span>
      <div><span>Clock In</span><strong>${formatTime(attendance?.clockInAt)}</strong></div>
      <div><span>Clock Out</span><strong>${formatTime(attendance?.clockOutAt)}</strong></div>
      <div><span>Jenis hari</span><strong>${attendance?.workDayType || '—'}</strong></div>
      <div><span>Lembur</span><strong>${formatMinutes(attendance?.overtimeMinutes)}</strong></div>`;

    const button = $('#clockActionButton');
    const holiday = $('#holidayOption');
    button.classList.toggle('is-out', summary.nextAction === 'clock-out');
    holiday.hidden = summary.nextAction !== 'clock-in';
    if (summary.nextAction === 'clock-in') {
      button.textContent = 'Clock In Sekarang';
      button.disabled = false;
    } else if (summary.nextAction === 'clock-out') {
      button.textContent = 'Clock Out Sekarang';
      button.disabled = false;
    } else {
      button.textContent = 'Absensi Hari Ini Sudah Lengkap';
      button.disabled = true;
    }
  };

  const fetchInfo = async () => {
    if (!code) {
      showError('Kode QR tidak ditemukan. Scan ulang QR yang dibuat dari halaman Absensi PIC.');
      return;
    }
    try {
      const response = await fetch(`/api/pic/qr/info?code=${encodeURIComponent(code)}`, { cache:'no-store' });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.message || 'QR tidak ditemukan atau sedang dinonaktifkan.');
      summary = payload;
      clockOffsetMs = new Date(payload.serverTime).getTime() - Date.now();
      render();
    } catch (error) {
      showError(error.message);
    }
  };

  const submitAttendance = async () => {
    if (!summary || submitting || summary.nextAction === 'completed') return;
    submitting = true;
    const button = $('#clockActionButton');
    const message = $('#clockMessage');
    button.disabled = true;
    message.className = 'clock-message';
    message.textContent = 'Menyimpan absensi ke dashboard…';
    try {
      const response = await fetch('/api/pic/qr/attendance', {
        method:'POST',
        headers:{ 'Content-Type':'application/json' },
        body:JSON.stringify({
          code,
          deviceId,
          deviceLabel,
          action:'auto',
          forceHoliday:Boolean($('#forceHoliday')?.checked)
        })
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.message || 'Absensi tidak dapat diproses.');
      summary = payload;
      clockOffsetMs = new Date(payload.serverTime).getTime() - Date.now();
      render();
      message.textContent = payload.action === 'clock-in' ? 'Clock In berhasil dan langsung tersinkron.' : 'Clock Out berhasil dan langsung tersinkron.';
    } catch (error) {
      message.className = 'clock-message is-error';
      message.textContent = error.message;
      await fetchInfo();
    } finally {
      submitting = false;
      if (summary?.nextAction !== 'completed') button.disabled = false;
    }
  };

  const tick = () => {
    const now = new Date(Date.now() + clockOffsetMs);
    $('#clockNow').textContent = new Intl.DateTimeFormat('id-ID', { timeZone:'Asia/Jakarta', hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23' }).format(now);
  };

  $('#clockActionButton').addEventListener('click', submitAttendance);
  $('#clockRetryButton').addEventListener('click', () => {
    $('#clockError').hidden = true;
    $('#clockLoading').hidden = false;
    fetchInfo();
  });
  tick();
  setInterval(tick, 1000);
  fetchInfo();
})();
