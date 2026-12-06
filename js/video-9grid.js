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

export function compute9Timestamps(duration) {
  const d = Math.max(10, Number(duration) || 60);
  const t1 = Math.min(3.0, d * 0.03);
  const mids = [0.14, 0.28, 0.42, 0.56, 0.70, 0.82].map(r => d * r);
  const t8 = Math.min(d - 0.8, Math.max(d * 0.91, d - 12));
  const t9 = Math.min(d - 0.3, Math.max(d * 0.965, d - 3));
  return [t1, ...mids, t8, t9];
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

/**
 * Extract 9 keyframes from a local video File and stitch into a 1500x900 3x3 JPEG contact sheet (~180KB).
 * Returns { dataUrl, base64, durationSeconds, width, height, sizeKB }
 */
export async function extractVideo9GridInBrowser(file, onProgress = null) {
  const blobUrl = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = blobUrl;

  try {
    if (onProgress) onProgress('正在读取本地视频信息（不上传原视频）…');
    await new Promise((resolve, reject) => {
      const to = setTimeout(() => reject(new Error('读取视频超时，请换用 MP4 格式')), 15000);
      video.onloadedmetadata = () => { clearTimeout(to); resolve(); };
      video.onerror = () => { clearTimeout(to); reject(new Error('浏览器无法解码该视频格式，请转为 MP4 后重试')); };
    });

    const duration = Number(video.duration || 0);
    if (!Number.isFinite(duration) || duration < 5) {
      throw new Error('视频时长过短或无法读取');
    }

    const tileW = 500;
    const tileH = 300;
    const canvas = document.createElement('canvas');
    canvas.width = tileW * 3;
    canvas.height = tileH * 3;
    const ctx = canvas.getContext('2d');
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
      if (onProgress) onProgress(`正在本地抽取第 ${i + 1}/9 帧（${fmtTs(times[i])}）…`);
      await seekVideo(video, times[i]);

      const col = i % 3;
      const row = Math.floor(i / 3);
      const x0 = col * tileW;
      const y0 = row * tileH;

      ctx.fillStyle = '#070c17';
      ctx.fillRect(x0, y0, tileW, tileH);
      ctx.drawImage(video, x0 + ox, y0 + oy, dw, dh);

      // Subtle cyan border + timestamp pill
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x0 + 0.5, y0 + 0.5, tileW - 1, tileH - 1);

      const label = `#${i + 1} ${fmtTs(times[i])}`;
      ctx.fillStyle = 'rgba(7, 12, 23, 0.82)';
      ctx.fillRect(x0 + 8, y0 + 8, 96, 22);
      ctx.fillStyle = '#6ee7ff';
      ctx.font = 'bold 13px monospace';
      ctx.fillText(label, x0 + 14, y0 + 23);
    }

    const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
    const base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '');
    return {
      dataUrl,
      base64,
      durationSeconds: Number(duration.toFixed(1)),
      width: vw,
      height: vh,
      sizeKB: Math.round((base64.length * 0.75) / 1024)
    };
  } finally {
    video.src = '';
    URL.revokeObjectURL(blobUrl);
  }
}
