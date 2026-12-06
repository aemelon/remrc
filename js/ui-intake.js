/**
 * Player Self-Upload Portal: Score Screenshot Recognition + Linked Handcam Video (Bilibili BV/URL or Cloud Drive)
 * Players must log into their individual account (A1..J3); can ONLY submit scores for themselves!
 */

import { ROUND_DEFS, computeEntryMetrics, crossVerifyScore, validateSubmissionAgainstRules } from './rules.js';
import { getChartsDb, matchPhigrosChart } from './charts-db.js';
import { recognizePhigrosScreenshot, loadVisionConfig, fileToDataUrl, downscaleImageDataUrl } from './recognizer.js';
import { parseHandcamLink, openHandcamModal } from './video-helper.js';
import { extractVideo9GridInBrowser } from './video-9grid.js';
import { getActiveBackendKind, recognizeViaBackend } from './backend.js';

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderIntake(container, tournament, intakeState, session, callbacks) {
  const user = session?.user || null;

  if (!user) {
    container.innerHTML = `
      <section class="card auth-gate-card">
        <div class="dz-icon">⬡</div>
        <h3>请先登录你的个人参赛账号</h3>
        <p class="sub">每位选手使用主办方分配的专属账号（如 <code>A1</code> ~ <code>J3</code>）上传成绩图与手元链接，防止冒名与篡改。</p>
        <div style="margin-top:16px">
          <button class="btn-primary" id="btnOpenLoginFromIntake">立即登录账号</button>
        </div>
        ${tournament.meta?.isDemo ? `<p class="sub" style="margin-top:14px">本地演示测试账号：选手 <code>A1</code> / <code>phi2026</code>，管理员 <code>ADMIN</code> / <code>remrc2026</code></p>` : ''}
      </section>
    `;
    container.querySelector('#btnOpenLoginFromIntake')?.addEventListener('click', () => callbacks.onOpenLogin());
    return;
  }

  const backendKind = getActiveBackendKind();
  const visionCfg = loadVisionConfig();
  const engineStatus = backendKind === 'cloudflare'
    ? 'Cloudflare 云端安全后端 Vision AI（防前端篡改）'
    : (backendKind === 'supabase'
      ? 'Supabase 云端安全后端 Vision AI（防前端篡改）'
      : (visionCfg.apiKey ? `浏览器 Vision API（${esc(visionCfg.model)}）` : '本地浏览器 OCR（免 Key 可用）'));

  const teams = tournament.teams || [];
  const selectedRound = Number(intakeState.round || tournament.meta?.activeRound || 1);
  const roundToken = tournament.meta?.antiCheatTokens?.[String(selectedRound)] || `ReMRC-R${selectedRound}`;

  // Lock player to logged-in user unless ADMIN
  const isAdmin = user.role === 'admin';
  const selectedTeamId = isAdmin ? (intakeState.teamId || teams[0]?.id || '') : user.teamId;
  const selectedTeam = teams.find(t => t.id === selectedTeamId) || teams[0];
  const players = selectedTeam?.players || [];
  const selectedPlayerId = isAdmin ? (intakeState.playerId || players[0]?.id || '') : user.id;

  const parsedHandcam = parseHandcamLink(intakeState.handcamRaw, intakeState.handcamCode);
  const rec = intakeState.recognition;

  container.innerHTML = `
    <div class="intake-grid">
      <section class="card intake-left">
        <div class="card-head">
          <div>
            <h3>上传 Phigros 成绩图 & 关联手元录像</h3>
            <p class="sub">当前登录：<strong>${esc(user.accountCode)} · ${esc(user.name)}</strong>${isAdmin ? '（管理员可代录）' : '（成绩仅计入本人账号）'}</p>
          </div>
          <span class="pill-cyan">${engineStatus}</span>
        </div>

        <div class="token-callout">
          <span>本轮手元开场防伪口令：</span>
          <strong class="mono cyan-text">${esc(roundToken)}</strong>
          <small>（录手元前 3 秒请展示口令纸条或手势，供本地 AI 批阅核验）</small>
        </div>

        <div class="form-row-3">
          <label class="field">
            <span>提交轮次</span>
            <select id="intakeRound">
              ${ROUND_DEFS.filter(r => !r.sealed).map(r => `
                <option value="${r.no}" ${r.no === selectedRound ? 'selected' : ''}>
                  ${r.label} · ${r.modeCn}（×${r.multiplier}）
                </option>`).join('')}
            </select>
          </label>
          <label class="field">
            <span>所属小组</span>
            ${isAdmin
              ? `<select id="intakeTeam">${teams.map(t => `<option value="${esc(t.id)}" ${t.id === selectedTeamId ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select>`
              : `<input type="text" readonly value="${esc(selectedTeam?.name || user.teamId)}">`}
          </label>
          <label class="field">
            <span>选手账号</span>
            ${isAdmin
              ? `<select id="intakePlayer">${players.map(p => `<option value="${esc(p.id)}" ${p.id === selectedPlayerId ? 'selected' : ''}>${esc(p.accountCode)} · ${esc(p.name)}</option>`).join('')}</select>`
              : `<input type="text" readonly value="${esc(user.accountCode)} · ${esc(user.name)}">`}
          </label>
        </div>

        <!-- Step 1: Handcam Video Link -->
        <div class="handcam-input-box">
          <div class="hib-head">
            <strong>① 关联手元录像（必填 · 支持 B站 BV号 / 链接 或 网盘分享链接）</strong>
            ${parsedHandcam ? `<button class="btn-watch-xs" id="btnPreviewHandcam">▶ 预览验证视频</button>` : ''}
          </div>
          <div class="hib-row">
            <input type="text" id="handcamRawInput" value="${esc(intakeState.handcamRaw || '')}"
              placeholder="输入 BV1xxxxxxxxx、B站链接，或直接粘贴 123云盘 / 夸克 / 百度网盘 分享文本">
            <input type="text" id="handcamCodeInput" class="inp-code" value="${esc(intakeState.handcamCode || parsedHandcam?.code || '')}"
              placeholder="提取码(选填)">
          </div>
          <div class="hib-status">
            ${parsedHandcam
              ? `<span class="ok-tick">✓ 已识别：${esc(parsedHandcam.providerLabel)}${parsedHandcam.bvid ? ` (${esc(parsedHandcam.bvid)})` : ''}${parsedHandcam.code ? ` · 提取码 ${esc(parsedHandcam.code)}` : ''}</span>`
              : `<span class="muted">提示：B 站投稿请设为「<strong>公开</strong>」（云端 24h 自动抓取高清预览帧 AI 核验）；用网盘时强烈建议点下方按钮本地 3 秒秒抽九宫格！</span>`}
          </div>
          <div class="hib-sheet-row">
            <label class="btn-secondary small file-btn">
              ⚡ 选本地手元视频 3 秒生成九宫格（免传原视频 · 5 秒秒过 AI 核验！）
              <input type="file" id="handcamVideoFileInput" accept="video/*" hidden>
            </label>
            ${intakeState.sheetProgress ? `<span class="sub">${esc(intakeState.sheetProgress)}</span>` : ''}
            ${intakeState.contactSheetDataUrl
              ? `<span class="ok-tick">✓ 已生成九宫格 (${intakeState.videoDurationSeconds}s · ${intakeState.sheetSizeKB}KB)，提交即刻出 AI 审核结果！</span>`
              : ''}
          </div>
          ${intakeState.contactSheetDataUrl ? `
            <div class="sheet-preview" style="margin-top:8px">
              <img src="${intakeState.contactSheetDataUrl}" alt="本地抽取的 3x3 手元九宫格" style="max-height:160px">
            </div>` : ''}
        </div>

        <!-- Step 2: Score Screenshot Dropzone -->
        <div class="dropzone ${intakeState.busy ? 'busy' : ''}" id="dropzone" tabindex="0">
          <input type="file" id="fileInput" accept="image/*" hidden>
          ${intakeState.previewUrl
            ? `<img class="preview-img" src="${intakeState.previewUrl}" alt="待识别成绩图">`
            : `<div class="dz-placeholder">
                <div class="dz-icon">⬡</div>
                <div class="dz-title">② 点击上传 Phigros 成绩图、拖入文件，或按 <kbd>Ctrl + V</kbd> 粘贴</div>
                <div class="dz-sub">自动识别课题模式（三曲总结算 / 单曲）或普通模式结算图，匹配官方 329 首定数库</div>
               </div>`}
        </div>

        ${intakeState.progressText ? `<div class="progress-bar-msg">${esc(intakeState.progressText)}</div>` : ''}
        ${intakeState.errorText ? `<div class="error-box">${esc(intakeState.errorText)}</div>` : ''}
      </section>

      <section class="card intake-right">
        <div class="card-head">
          <div>
            <h3>③ 核对识别结果并提交上榜</h3>
            <p class="sub">提交后即刻上榜并自动触发 <strong>24h 云端 AI 手元核验</strong>（B 站公开链接约 30–60 秒自动点亮「✓ AI 核验通过」，无需主办方开机）</p>
          </div>
          <button class="btn-ghost small" id="btnManualBlank">+ 手动填分（仍需手元）</button>
        </div>

        ${rec ? renderRecognitionEditor(rec, tournament, selectedRound, selectedTeamId, selectedPlayerId, parsedHandcam) : `
          <div class="empty-state">
            在左侧填好 <strong>B 站 BV 号 / 云盘手元链接</strong> 并上传 <strong>Phigros 成绩图</strong> 后，识别结果与赛制校验会立即显示在这里。
          </div>
        `}
      </section>
    </div>

    <datalist id="phigrosSongList">
      ${getChartsDb().map(c => `<option value="${esc(c.song)}"></option>`).join('')}
    </datalist>
  `;

  container.querySelector('#intakeRound').addEventListener('change', e => {
    callbacks.onUpdateIntake({ round: Number(e.target.value) });
  });
  container.querySelector('#intakeTeam')?.addEventListener('change', e => {
    const t = teams.find(x => x.id === e.target.value);
    callbacks.onUpdateIntake({ teamId: e.target.value, playerId: t?.players?.[0]?.id || '' });
  });
  container.querySelector('#intakePlayer')?.addEventListener('change', e => {
    callbacks.onUpdateIntake({ playerId: e.target.value });
  });

  const rawInp = container.querySelector('#handcamRawInput');
  const codeInp = container.querySelector('#handcamCodeInput');
  rawInp.addEventListener('change', () => {
    const p = parseHandcamLink(rawInp.value, codeInp.value);
    callbacks.onUpdateIntake({ handcamRaw: rawInp.value, handcamCode: codeInp.value || p?.code || '' });
  });
  codeInp.addEventListener('change', () => {
    callbacks.onUpdateIntake({ handcamCode: codeInp.value });
  });

  // In-browser 3-second local 9-grid contact sheet extraction (zero video upload!)
  container.querySelector('#handcamVideoFileInput')?.addEventListener('change', async e => {
    const vFile = e.target.files?.[0];
    if (!vFile) return;
    try {
      callbacks.onUpdateIntake({ sheetProgress: '正在读取本地视频…' });
      const res = await extractVideo9GridInBrowser(vFile, msg => {
        callbacks.onUpdateIntake({ sheetProgress: msg });
      });
      callbacks.onUpdateIntake({
        contactSheetDataUrl: res.dataUrl,
        contactSheetBase64: res.base64,
        videoDurationSeconds: res.durationSeconds,
        sheetSizeKB: res.sizeKB,
        sheetProgress: ''
      });
      callbacks.onToast(`本地 3×3 九宫格生成成功（${res.sizeKB}KB，未上传原视频），提交即刻出 AI 审核结果！`, 'success');
    } catch (err) {
      callbacks.onUpdateIntake({ sheetProgress: '' });
      callbacks.onToast(err.message || '本地抽帧失败', 'error');
    }
  });

  container.querySelector('#btnPreviewHandcam')?.addEventListener('click', () => {
    if (!parsedHandcam) return;
    openHandcamModal({
      round: selectedRound,
      song: rec?.items?.[0]?.song || '预览手元视频',
      difficulty: rec?.items?.[0]?.difficulty || 'IN',
      constant: rec?.items?.[0]?.constant || 16.1,
      acc: rec?.items?.[0]?.acc || 0,
      singleRks: rec?.items?.[0]?.singleRks || 0,
      handcamRaw: intakeState.handcamRaw,
      handcamProvider: parsedHandcam.provider,
      handcamBvid: parsedHandcam.bvid,
      handcamUrl: parsedHandcam.url,
      handcamCode: parsedHandcam.code,
      handcamStatus: 'pending'
    }, { playerName: user.name, teamName: selectedTeam?.name || '' });
  });

  const dz = container.querySelector('#dropzone');
  const fileInput = container.querySelector('#fileInput');
  dz.addEventListener('click', () => fileInput.click());
  dz.addEventListener('dragover', e => { e.preventDefault(); dz.classList.add('dragover'); });
  dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
  dz.addEventListener('drop', e => {
    e.preventDefault();
    dz.classList.remove('dragover');
    const file = e.dataTransfer?.files?.[0];
    if (file && file.type.startsWith('image/')) handleImageFile(file, tournament, intakeState, callbacks);
  });
  fileInput.addEventListener('change', e => {
    const file = e.target.files?.[0];
    if (file) handleImageFile(file, tournament, intakeState, callbacks);
  });

  container.querySelector('#btnManualBlank').addEventListener('click', () => {
    const rDef = ROUND_DEFS.find(r => r.no === selectedRound);
    const mode = rDef?.mode || 'course';
    const count = mode === 'course' ? 3 : 1;
    const items = Array.from({ length: count }).map((_, i) => ({
      order: i + 1,
      song: '',
      difficulty: 'IN',
      constant: 16.1,
      score: mode === 'course' ? 985000 : 990000,
      acc: 0.985,
      singleRks: computeEntryMetrics({ mode, score: 985000, acc: 0.985, constant: 16.1 }).singleRks,
      judgments: {},
      mathVerified: false,
      verifyWarnings: []
    }));
    callbacks.onUpdateIntake({
      recognition: {
        engine: '手动填报（将由手元 AI 核验比对结尾分数）',
        isPhigrosResult: true,
        mode,
        courseTotalScore: mode === 'course' ? 2955000 : null,
        courseBadge: mode === 'course' ? '金48' : null,
        items,
        notes: ''
      },
      errorText: ''
    });
  });

  if (rec) {
    bindEditorEvents(container, rec, tournament, selectedRound, selectedTeamId, selectedPlayerId, intakeState, callbacks);
  }
}

export async function handleImageFile(file, tournament, intakeState, callbacks) {
  const rawDataUrl = await fileToDataUrl(file);
  const compactDataUrl = await downscaleImageDataUrl(rawDataUrl, 1280);
  callbacks.onUpdateIntake({
    previewUrl: compactDataUrl,
    imageDataUrl: compactDataUrl,
    busy: true,
    progressText: '正在准备图片并识别…',
    errorText: ''
  });

  try {
    const backendKind = getActiveBackendKind();
    const rec = await recognizePhigrosScreenshot(
      compactDataUrl,
      msg => callbacks.onUpdateIntake({ progressText: msg }),
      backendKind !== 'local' ? recognizeViaBackend : null
    );
    callbacks.onUpdateIntake({ recognition: rec, busy: false, progressText: '' });
  } catch (err) {
    callbacks.onUpdateIntake({ busy: false, progressText: '', errorText: err.message || '图片识别失败' });
  }
}

function renderRecognitionEditor(rec, tournament, roundNo, teamId, playerId, parsedHandcam) {
  const rDef = ROUND_DEFS.find(r => r.no === Number(roundNo));
  const mult = rDef?.multiplier || 0;

  let totalRksSum = 0;
  const rowsHtml = (rec.items || []).map((it, idx) => {
    const metrics = computeEntryMetrics({ mode: rec.mode, score: it.score, acc: it.acc, constant: it.constant });
    it.acc = metrics.acc;
    it.singleRks = metrics.singleRks;
    totalRksSum += metrics.singleRks;

    const ruleCheck = validateSubmissionAgainstRules({
      round: roundNo, teamId, playerId, mode: rec.mode,
      song: it.song, difficulty: it.difficulty, constant: it.constant
    }, tournament);

    const allWarnings = [...(it.verifyWarnings || []), ...(ruleCheck.warnings || [])];

    return `
      <div class="rec-item" data-idx="${idx}">
        <div class="rec-item-head">
          <span class="rec-order">#${idx + 1}</span>
          <span class="tag ${ruleCheck.slotType === 'fixed' ? 'tag-fixed' : 'tag-self'}">
            ${ruleCheck.slotType === 'fixed' ? '固定曲目' : '自选曲目'}
          </span>
          ${it.mathVerified ? '<span class="ok-tick">✓ 数学验算通过</span>' : ''}
          <span class="mono cyan-text rec-rks-out">单曲 rks ${metrics.singleRks.toFixed(4)} → +${(metrics.singleRks * mult).toFixed(2)}</span>
          ${rec.items.length > 1 ? `<button class="btn-icon-del" data-del-item="${idx}" title="删除">×</button>` : ''}
        </div>

        <div class="rec-fields">
          <label class="field span-2">
            <span>曲名（自动匹配官方定数库）</span>
            <input type="text" list="phigrosSongList" data-field="song" value="${esc(it.song)}" placeholder="输入或核对曲名">
          </label>
          <label class="field">
            <span>难度</span>
            <select data-field="difficulty">
              ${['EZ', 'HD', 'IN', 'AT'].map(d => `<option value="${d}" ${it.difficulty === d ? 'selected' : ''}>${d}</option>`).join('')}
            </select>
          </label>
          <label class="field">
            <span>官方定数</span>
            <input type="number" step="0.1" min="1" max="20" data-field="constant" value="${Number(it.constant || 0).toFixed(1)}">
          </label>
          <label class="field">
            <span>${rec.mode === 'course' ? '课题单曲分 (0~1000000)' : '普通总分'}</span>
            <input type="number" step="1" min="0" max="1000000" data-field="score" value="${it.score ?? ''}">
          </label>
          <label class="field">
            <span>ACC (%)</span>
            <input type="number" step="0.01" min="0" max="100" data-field="accPct" value="${(metrics.acc * 100).toFixed(2)}" ${rec.mode === 'course' ? 'readonly' : ''}>
          </label>
        </div>

        ${allWarnings.length ? `<div class="rec-warnings">${allWarnings.map(w => `<div>⚠ ${esc(w)}</div>`).join('')}</div>` : ''}
      </div>
    `;
  }).join('');

  return `
    <div class="rec-meta-bar">
      <span>引擎：<strong>${esc(rec.engine)}</strong></span>
      <label class="inline-select">
        模式：
        <select id="recModeSelect">
          <option value="course" ${rec.mode === 'course' ? 'selected' : ''}>课题模式（单曲分÷100w）</option>
          <option value="normal" ${rec.mode === 'normal' ? 'selected' : ''}>普通模式（直接取 ACC）</option>
        </select>
      </label>
      ${rec.mode === 'course' ? `<span>总分：<strong class="mono">${rec.courseTotalScore ?? '—'}</strong> · 牌子：<strong class="cyan-text">${esc(rec.courseBadge || '—')}</strong></span>` : ''}
    </div>

    ${rec.notes ? `<div class="rec-note">${esc(rec.notes)}</div>` : ''}
    <div class="rec-items-list">${rowsHtml}</div>

    <div class="rec-summary-bar">
      <div>
        本批合计单曲 rks：<strong class="mono cyan-text">${totalRksSum.toFixed(4)}</strong>
        · R${roundNo}（×${mult}）预计加分：<strong class="mono cyan-text">+${(totalRksSum * mult).toFixed(2)}</strong>
        ${!parsedHandcam ? ' · <span style="color:#fda4af">⚠ 请先在左侧填写手元链接/BV号</span>' : ''}
      </div>
      <div class="rec-actions">
        <button class="btn-ghost" id="btnAddItemRow">+ 增加一首</button>
        <button class="btn-primary" id="btnSubmitScore">确认提交成绩与手元</button>
      </div>
    </div>
  `;
}

function bindEditorEvents(container, rec, tournament, roundNo, teamId, playerId, intakeState, callbacks) {
  container.querySelector('#recModeSelect')?.addEventListener('change', e => {
    rec.mode = e.target.value;
    callbacks.onUpdateIntake({ recognition: { ...rec } });
  });

  container.querySelectorAll('.rec-item').forEach(row => {
    const idx = Number(row.dataset.idx);
    const it = rec.items[idx];

    row.querySelector('[data-field="song"]').addEventListener('change', e => {
      it.song = e.target.value.trim();
      const matched = matchPhigrosChart(it.song, it.difficulty);
      if (matched) {
        it.song = matched.song;
        it.songId = matched.songId;
        it.difficulty = matched.difficulty;
        it.constant = matched.constant;
      }
      callbacks.onUpdateIntake({ recognition: { ...rec } });
    });

    row.querySelector('[data-field="difficulty"]').addEventListener('change', e => {
      it.difficulty = e.target.value;
      const matched = matchPhigrosChart(it.song, it.difficulty);
      if (matched && matched.allDiffs[it.difficulty] !== undefined) it.constant = matched.allDiffs[it.difficulty];
      callbacks.onUpdateIntake({ recognition: { ...rec } });
    });

    row.querySelector('[data-field="constant"]').addEventListener('change', e => {
      it.constant = Number(e.target.value) || 0;
      callbacks.onUpdateIntake({ recognition: { ...rec } });
    });

    row.querySelector('[data-field="score"]').addEventListener('change', e => {
      it.score = Number(e.target.value) || 0;
      if (rec.mode === 'course') {
        it.acc = Math.min(1, Math.max(0, it.score / 1000000));
        if (rec.items.length === 3) rec.courseTotalScore = rec.items.reduce((a, x) => a + Number(x.score || 0), 0);
      }
      const v = crossVerifyScore({ mode: rec.mode, score: it.score, acc: it.acc, judgments: it.judgments });
      it.mathVerified = v.verified;
      it.verifyWarnings = v.warnings;
      callbacks.onUpdateIntake({ recognition: { ...rec } });
    });

    row.querySelector('[data-field="accPct"]').addEventListener('change', e => {
      it.acc = Math.min(1, Math.max(0, Number(e.target.value) / 100));
      callbacks.onUpdateIntake({ recognition: { ...rec } });
    });

    row.querySelector('[data-del-item]')?.addEventListener('click', () => {
      rec.items.splice(idx, 1);
      callbacks.onUpdateIntake({ recognition: { ...rec } });
    });
  });

  container.querySelector('#btnAddItemRow')?.addEventListener('click', () => {
    rec.items.push({ order: rec.items.length + 1, song: '', difficulty: 'IN', constant: 16.1, score: 980000, acc: 0.98, singleRks: 0, judgments: {}, mathVerified: false, verifyWarnings: [] });
    callbacks.onUpdateIntake({ recognition: { ...rec } });
  });

  container.querySelector('#btnSubmitScore')?.addEventListener('click', () => {
    const rawLink = container.querySelector('#handcamRawInput')?.value?.trim() || intakeState.handcamRaw || '';
    const code = container.querySelector('#handcamCodeInput')?.value?.trim() || intakeState.handcamCode || '';
    const parsed = parseHandcamLink(rawLink, code);
    if (!parsed) {
      callbacks.onToast('请先填写有效的 B 站链接 / BV 号，或网盘手元链接！', 'error');
      return;
    }
    const validItems = rec.items.filter(it => it.song && Number(it.constant) > 0);
    if (!validItems.length) {
      callbacks.onToast('请至少确认 1 首有效曲目与定数', 'error');
      return;
    }
    callbacks.onSubmit({
      round: Number(roundNo),
      playerId,
      items: validItems,
      courseTotalScore: rec.mode === 'course' ? rec.courseTotalScore : null,
      courseBadge: rec.mode === 'course' ? rec.courseBadge : null,
      imageDataUrl: intakeState.imageDataUrl || null,
      handcamRaw: rawLink,
      handcamCode: code || parsed.code || '',
      contactSheetBase64: intakeState.contactSheetBase64 || null,
      videoDurationSeconds: intakeState.videoDurationSeconds || null
    });
  });
}
