/**
 * Client-Side HTML5 <video> -> 3x3 9-Grid Contact Sheet Extractor (Zero Video Upload!)
 *
 * Extracts 9 keyframes locally inside the player's/admin's browser in ~2-4 seconds
 * without ever uploading the huge 300MB+ video file.
 * Works for ANY local video file (MP4/MOV/WEBM) regardless of whether the archive link
 * is on Bilibili, Baidu Pan, Quark, or 123pan!
 */

function fmtTs(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const m = String(Math.floor(s / 60)).padStart(2, '0');
  const r = String(s % 60).padStart(2, '0');
  return `${m}:${r}`;
}

function cryptoRand01() {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] / 4294967296;
  }
  return Math.random();
}

function randBetween(minVal, maxVal) {
  const lo = Math.min(minVal, maxVal);
  const hi = Math.max(minVal, maxVal);
  return Number((lo + cryptoRand01() * (hi - lo)).toFixed(2));
}

/**
 * Cryptographic stratified random 9-frame sampling (anti-cheat):
 * - #1: random opening frame
 * - #2..#7: 6 random frames across 6 stratified gameplay bands (09%..88%) so all songs are covered unpredictably
 * - #8..#9: random late-gameplay & settlement frames so final score screen is still captured reliably
 */
export function compute9Timestamps(duration) {
  const d = Math.max(10, Number(duration) || 60);
  const t1 = randBetween(Math.min(1.0, d * 0.015), Math.min(10.0, d * 0.075));

  const bandStart = d * 0.09;
  const bandEnd = d * 0.88;
  const bandWidth = (bandEnd - bandStart) / 6;
  const mids = [];
  for (let i = 0; i < 6; i++) {
    const lo = bandStart + i * bandWidth + bandWidth * 0.08;
    const hi = bandStart + (i + 1) * bandWidth - bandWidth * 0.08;
    mids.push(randBetween(lo, hi));
  }

  const end1Lo = Math.max(d * 0.89, d - 16);
  const end1Hi = Math.min(d - 4.5, Math.max(end1Lo + 0.5, d * 0.945));
  const t8 = randBetween(end1Lo, Math.max(end1Lo, end1Hi));

  const end2Lo = Math.max(t8 + 0.8, Math.max(d * 0.955, d - 4.8));
  const end2Hi = Math.max(end2Lo, d - 0.5);
  const t9 = randBetween(end2Lo, end2Hi);

  return [t1, ...mids, t8, t9].map(t => Math.max(0.3, Math.min(d - 0.3, t)));
}

function seekVideo(video, targetSec) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) { settled = true; resolve(); }
    }, 4500);
    const onSeeked = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onErr);
      resolve();
    };
    const onErr = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onErr);
      reject(new Error('视频解码失败，请确认格式为常见 MP4/MOV'));
    };
    video.addEventListener('seeked', onSeeked, { once: true });
    video.addEventListener('error', onErr, { once: true });
    try {
      video.currentTime = Math.max(0, Math.min(targetSec, (video.duration || targetSec) - 0.1));
    } catch (err) {
      clearTimeout(timer);
      reject(err);
    }
  });
}

function nextFrame() {
  return new Promise(resolve => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => setTimeout(resolve, 24));
    } else {
      setTimeout(resolve, 32);
    }
  });
}

function isFrameNearlyBlack(ctx, x0, y0, w, h) {
  try {
    const data = ctx.getImageData(x0 + Math.floor(w * 0.25), y0 + Math.floor(h * 0.25), Math.max(4, Math.floor(w * 0.5)), Math.max(4, Math.floor(h * 0.5))).data;
    let sum = 0;
    const step = 16;
    let count = 0;
    for (let i = 0; i < data.length; i += 4 * step) {
      sum += data[i] + data[i + 1] + data[i + 2];
      count++;
    }
    return count > 0 && (sum / count) < 8;
  } catch (_) {
    return false;
  }
}

/**
 * Extract 9 keyframes from a local video File and stitch into a 1500x900 3x3 JPEG contact sheet (~180KB).
 * Hardened for iOS Safari, Android Chrome, WeChat WebView, and PC browsers.
 * Returns { dataUrl, base64, durationSeconds, width, height, sizeKB }
 */
export async function extractVideo9GridInBrowser(file, onProgress = null) {
  const blobUrl = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.defaultMuted = true;
  video.playsInline = true;
  video.setAttribute('muted', '');
  video.setAttribute('playsinline', '');
  video.setAttribute('webkit-playsinline', '');
  video.preload = 'auto';
  video.src = blobUrl;

  try {
    if (onProgress) onProgress('正在读取本地视频信息（不上传原视频）…');
    await new Promise((resolve, reject) => {
      const to = setTimeout(() => reject(new Error('读取视频超时，请确认视频为常见 MP4/MOV 格式')), 18000);
      const done = () => {
        if (video.readyState >= 2 || video.videoWidth > 0) {
          clearTimeout(to);
          resolve();
        }
      };
      video.onloadeddata = done;
      video.onloadedmetadata = () => {
        if (video.readyState >= 2) done();
        else setTimeout(done, 250);
      };
      video.onerror = () => { clearTimeout(to); reject(new Error('浏览器无法解码该视频编码，请转为常见 H.264 MP4 后重试')); };
      video.load();
    });

    // Prime decoder on iOS Safari / mobile WebViews so seeked frames actually paint instead of black!
    try {
      const p = video.play();
      if (p && typeof p.then === 'function') await p.catch(() => {});
      video.pause();
    } catch (_) {}

    const duration = Number(video.duration || 0);
    if (!Number.isFinite(duration) || duration < 4) {
      throw new Error('视频时长过短或无法读取');
    }

    const tileW = 800;
    const tileH = 450;
    const canvas = document.createElement('canvas');
    canvas.width = tileW * 3;
    canvas.height = tileH * 3;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#070c17';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const times = compute9Timestamps(duration);
    const vw = video.videoWidth || 1280;
    const vh = video.videoHeight || 720;
    const scale = Math.min(tileW / vw, tileH / vh);
    const dw = Math.round(vw * scale);
    const dh = Math.round(vh * scale);
    const ox = Math.round((tileW - dw) / 2);
    const oy = Math.round((tileH - dh) / 2);

    for (let i = 0; i < times.length; i++) {
      if (onProgress) onProgress(`正在本地抽取高清第 ${i + 1}/9 帧（${fmtTs(times[i])}）…`);
      await seekVideo(video, times[i]);
      await nextFrame();

      const col = i % 3;
      const row = Math.floor(i / 3);
      const x0 = col * tileW;
      const y0 = row * tileH;

      ctx.fillStyle = '#070c17';
      ctx.fillRect(x0, y0, tileW, tileH);
      ctx.drawImage(video, x0 + ox, y0 + oy, dw, dh);

      // Retry slightly shifted timestamp if mobile decoder hadn't painted the first seek frame yet
      if (isFrameNearlyBlack(ctx, x0 + ox, y0 + oy, dw, dh)) {
        await seekVideo(video, Math.min(duration - 0.2, times[i] + 0.35));
        await nextFrame();
        ctx.fillStyle = '#070c17';
        ctx.fillRect(x0, y0, tileW, tileH);
        ctx.drawImage(video, x0 + ox, y0 + oy, dw, dh);
      }

      // Subtle cyan border + crisp timestamp pill
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
      ctx.lineWidth = 2;
      ctx.strokeRect(x0 + 1, y0 + 1, tileW - 2, tileH - 2);

      const label = `#${i + 1} ${fmtTs(times[i])}`;
      ctx.fillStyle = 'rgba(7, 12, 23, 0.84)';
      ctx.fillRect(x0 + 10, y0 + 10, 122, 28);
      ctx.fillStyle = '#6ee7ff';
      ctx.font = 'bold 16px monospace';
      ctx.fillText(label, x0 + 18, y0 + 29);
    }

    // Export 2400x1350 HD JPEG (auto step quality down slightly only if extremely noisy frame exceeds 1.65M base64)
    let dataUrl = canvas.toDataURL('image/jpeg', 0.88);
    let base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '');
    if (base64.length > 1_650_000) {
      dataUrl = canvas.toDataURL('image/jpeg', 0.80);
      base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '');
    }
    if (base64.length > 1_650_000) {
      dataUrl = canvas.toDataURL('image/jpeg', 0.72);
      base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '');
    }
    return {
      dataUrl,
      base64,
      durationSeconds: Number(duration.toFixed(1)),
      width: vw,
      height: vh,
      sizeKB: Math.round((base64.length * 0.75) / 1024)
    };
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(blobUrl);
  }
}
