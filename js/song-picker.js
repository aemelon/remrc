/**
 * Cross-Platform Mobile & Desktop Searchable Phigros Song Picker
 * Replaces browser <datalist> (which fails on iOS Safari, WeChat WebView & many Android browsers).
 * - Inline viewport-aware searchable dropdown directly under the song input
 * - Full-height <dialog closedby="any"> bottom-sheet picker (with Safari backdrop-click fallback)
 * - Highlights current round's 8 fixed charts at the top (including custom charts like Phira 靈)
 * - Supports instant fuzzy search across all 332 official Phigros v4.2.0 charts & clickable EZ/HD/IN/AT difficulty pills
 */

import { getChartsDb, matchPhigrosChart, searchCharts } from './charts-db.js?v=20261219c';

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function normCompact(str) {
  return String(str || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g, '');
}

const DIFF_ORDER = ['EZ', 'HD', 'IN', 'AT'];

function pickDefaultDiff(diffs, preferred = 'IN') {
  const pref = String(preferred || 'IN').toUpperCase();
  if (diffs && diffs[pref] !== undefined) return pref;
  if (diffs && diffs.IN !== undefined) return 'IN';
  if (diffs && diffs.AT !== undefined) return 'AT';
  if (diffs && diffs.HD !== undefined) return 'HD';
  if (diffs && diffs.EZ !== undefined) return 'EZ';
  const keys = Object.keys(diffs || {});
  return keys[0] || 'IN';
}

function normalizeFixedCharts(fixedCharts) {
  if (!Array.isArray(fixedCharts)) return [];
  return fixedCharts
    .filter(fc => fc && String(fc.song || '').trim())
    .map(fc => {
      const diff = String(fc.difficulty || 'IN').toUpperCase();
      const constant = Number(fc.constant || 0);
      const official = matchPhigrosChart(fc.song, diff);
      const allDiffs = official?.allDiffs
        ? { ...official.allDiffs, ...(constant > 0 ? { [diff]: constant } : {}) }
        : (constant > 0 ? { [diff]: constant } : {});
      return {
        song: String(fc.song).trim(),
        songId: fc.songId || official?.songId || null,
        composer: fc.composer || official?.composer || '',
        difficulty: diff,
        constant: constant > 0 ? constant : (official?.constant || 0),
        allDiffs,
        isFixed: true
      };
    });
}

function filterFixed(fixedList, keyword) {
  const q = normCompact(keyword);
  if (!q) return fixedList;
  return fixedList.filter(fc => {
    const s = normCompact(fc.song);
    const c = normCompact(fc.composer);
    return s.includes(q) || c.includes(q) || q.includes(s);
  });
}

function filterOfficialCharts(keyword, limit = 60) {
  const db = getChartsDb();
  const q = String(keyword || '').trim();
  if (!q) return db.slice(0, limit);
  const compactQ = normCompact(q);
  const exactPrefix = [];
  const contains = [];
  for (const ch of db) {
    const s = normCompact(ch.song);
    const c = normCompact(ch.composer);
    if (s === compactQ || s.startsWith(compactQ)) exactPrefix.push(ch);
    else if (s.includes(compactQ) || c.includes(compactQ)) contains.push(ch);
  }
  const merged = [...exactPrefix, ...contains];
  if (merged.length < limit) {
    const seen = new Set(merged.map(x => x.id || x.song));
    const fuzzy = searchCharts(q, null, limit);
    for (const ch of fuzzy) {
      const k = ch.id || ch.song;
      if (!seen.has(k)) {
        seen.add(k);
        merged.push(ch);
      }
      if (merged.length >= limit) break;
    }
  }
  return merged.slice(0, limit);
}

/**
 * Match a typed song name against current round's fixed pool first, then official 332-song DB.
 */
export function matchSongInput(queryTitle, difficultyHint = 'IN', fixedCharts = []) {
  const raw = String(queryTitle || '').trim();
  if (!raw) return null;
  const q = normCompact(raw);
  const fixedList = normalizeFixedCharts(fixedCharts);
  const exactFixed = fixedList.find(fc => normCompact(fc.song) === q);
  if (exactFixed) {
    const prefDiff = String(difficultyHint || '').toUpperCase();
    const chosenDiff = (prefDiff && exactFixed.allDiffs[prefDiff] !== undefined)
      ? prefDiff
      : exactFixed.difficulty;
    const chosenConst = exactFixed.allDiffs[chosenDiff] ?? exactFixed.constant;
    return {
      songId: exactFixed.songId,
      song: exactFixed.song,
      composer: exactFixed.composer,
      difficulty: chosenDiff,
      constant: Number(chosenConst || exactFixed.constant || 0),
      allDiffs: exactFixed.allDiffs,
      isFixed: true
    };
  }
  const official = matchPhigrosChart(raw, difficultyHint);
  if (official) return { ...official, isFixed: false };
  return null;
}

/**
 * Open a native top-layer <dialog> searchable song picker (bottom sheet on mobile, centered modal on desktop).
 */
export function openSongPickerModal({
  title = '选择 Phigros 曲目',
  roundNo = null,
  fixedCharts = [],
  initialQuery = '',
  currentDifficulty = 'IN',
  onSelect
} = {}) {
  const old = document.getElementById('remrcSongPickerDialog');
  if (old) {
    try { if (old.open) old.close(); } catch (_) {}
    old.remove();
  }

  const fixedList = normalizeFixedCharts(fixedCharts);
  const totalDbCount = getChartsDb().length;
  const roundLabel = roundNo ? `R${roundNo}` : '本轮';

  const dialog = document.createElement('dialog');
  dialog.id = 'remrcSongPickerDialog';
  dialog.className = 'sp-dialog';
  dialog.setAttribute('closedby', 'any');
  dialog.setAttribute('aria-label', title);

  dialog.innerHTML = `
    <div class="sp-shell">
      <div class="sp-head">
        <div>
          <h3 class="sp-title">${esc(title)}</h3>
          <div class="sp-sub">点击曲目或右侧难度标签（EZ / HD / IN / AT）即自动填入曲名与官方定数</div>
        </div>
        <button type="button" class="btn-icon sp-close" id="spCloseBtn" aria-label="关闭选曲清单">✕</button>
      </div>
      <div class="sp-search-bar">
        <span class="sp-search-ic" aria-hidden="true">🔍</span>
        <input type="search" id="spSearchInput" class="sp-search-input"
          autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"
          value="${esc(initialQuery)}"
          placeholder="搜索曲名或曲师（共 ${totalDbCount} 首，支持拼音/英文/关键词）…">
        <button type="button" class="sp-clear-btn" id="spClearBtn" title="清空搜索" ${initialQuery ? '' : 'style="display:none"'}>×</button>
      </div>
      <div class="sp-body" id="spBodyList"></div>
    </div>
  `;

  document.body.appendChild(dialog);

  const searchInp = dialog.querySelector('#spSearchInput');
  const clearBtn = dialog.querySelector('#spClearBtn');
  const bodyEl = dialog.querySelector('#spBodyList');

  const closeDialog = () => {
    try {
      if (dialog.open) dialog.close();
    } catch (_) {}
    dialog.remove();
  };

  const commitSelection = (payload) => {
    closeDialog();
    if (typeof onSelect === 'function') onSelect(payload);
  };

  const renderList = (kw) => {
    const q = String(kw || '').trim();
    if (clearBtn) clearBtn.style.display = q ? '' : 'none';

    const matchedFixed = filterFixed(fixedList, q);
    const officialLimit = q ? 80 : totalDbCount;
    const matchedOfficial = filterOfficialCharts(q, officialLimit);

    let html = '';

    if (matchedFixed.length > 0) {
      html += `
        <div class="sp-section">
          <div class="sp-sec-title">📌 ${esc(roundLabel)} 本轮固定曲目（${matchedFixed.length} 首 · 点击即填）</div>
          <div class="sp-fixed-grid">
            ${matchedFixed.map((fc, idx) => `
              <button type="button" class="sp-fixed-card" data-sp-fixed="${idx}">
                <span class="sp-fc-name">${esc(fc.song)}</span>
                <span class="sp-diff-pill diff-${fc.difficulty.toLowerCase()}">${esc(fc.difficulty)} ${Number(fc.constant || 0).toFixed(1)}</span>
              </button>
            `).join('')}
          </div>
        </div>`;
    }

    html += `
      <div class="sp-section">
        <div class="sp-sec-title">🎵 官方曲库（${q ? `匹配 ${matchedOfficial.length} 首` : `全部 ${totalDbCount} 首`}）</div>
        ${matchedOfficial.length > 0 ? `
          <div class="sp-official-list">
            ${matchedOfficial.map((ch, idx) => {
              const diffs = ch.diffs || {};
              const diffBtns = DIFF_ORDER.filter(d => diffs[d] !== undefined).map(d => `
                <button type="button" class="sp-diff-pill diff-${d.toLowerCase()}" data-sp-off="${idx}" data-sp-diff="${d}">
                  ${d} ${Number(diffs[d]).toFixed(1)}
                </button>
              `).join('');
              return `
                <div class="sp-song-row">
                  <button type="button" class="sp-song-main" data-sp-off="${idx}">
                    <span class="sp-song-name">${esc(ch.song)}</span>
                    ${ch.composer ? `<span class="sp-song-composer">${esc(ch.composer)}</span>` : ''}
                  </button>
                  <div class="sp-diff-group">${diffBtns}</div>
                </div>`;
            }).join('')}
          </div>` : `
          <div class="sp-empty">未在官方曲库找到「${esc(q)}」</div>`}
        ${q ? `
          <div class="sp-custom-wrap">
            <button type="button" class="btn-ghost small sp-custom-btn" id="spUseCustomBtn">
              直接使用手动曲名「${esc(q)}」（适用于自制谱或新曲）
            </button>
          </div>` : ''}
      </div>`;

    bodyEl.innerHTML = html;

    bodyEl.querySelectorAll('[data-sp-fixed]').forEach(btn => {
      btn.addEventListener('click', () => {
        const fc = matchedFixed[Number(btn.dataset.spFixed)];
        if (!fc) return;
        commitSelection({
          song: fc.song,
          songId: fc.songId,
          difficulty: fc.difficulty,
          constant: fc.constant,
          allDiffs: fc.allDiffs,
          isFixed: true
        });
      });
    });

    bodyEl.querySelectorAll('[data-sp-off]').forEach(btn => {
      btn.addEventListener('click', () => {
        const ch = matchedOfficial[Number(btn.dataset.spOff)];
        if (!ch) return;
        const chosenDiff = btn.dataset.spDiff || pickDefaultDiff(ch.diffs, currentDifficulty);
        const constant = Number(ch.diffs?.[chosenDiff] ?? 0);
        commitSelection({
          song: ch.song,
          songId: ch.id || null,
          difficulty: chosenDiff,
          constant,
          allDiffs: ch.diffs || {},
          isFixed: false
        });
      });
    });

    bodyEl.querySelector('#spUseCustomBtn')?.addEventListener('click', () => {
      commitSelection({
        song: q,
        songId: null,
        difficulty: currentDifficulty || 'IN',
        constant: null,
        allDiffs: {},
        isFixed: false,
        isCustom: true
      });
    });
  };

  renderList(initialQuery);

  searchInp.addEventListener('input', () => renderList(searchInp.value));
  clearBtn.addEventListener('click', () => {
    searchInp.value = '';
    renderList('');
    searchInp.focus();
  });

  dialog.querySelector('#spCloseBtn')?.addEventListener('click', closeDialog);
  // Backdrop click light-dismiss fallback (for Safari / older browsers without closedby="any")
  dialog.addEventListener('click', e => {
    if (e.target === dialog) closeDialog();
  });
  dialog.addEventListener('cancel', () => {
    setTimeout(() => dialog.remove(), 0);
  });

  if (typeof dialog.showModal === 'function') {
    dialog.showModal();
  } else {
    dialog.setAttribute('open', '');
  }

  // Only auto-focus search on desktop so mobile opens cleanly showing the full fixed pool & list above fold
  if ((window.innerWidth || 1024) > 768) {
    setTimeout(() => searchInp.focus(), 40);
  }
}

/**
 * Attach a cross-platform inline searchable dropdown + modal trigger button to a song <input>.
 */
export function attachSongCombobox(inputEl, {
  roundNo = null,
  fixedCharts = [],
  getDifficulty = () => 'IN',
  onSelect,
  triggerBtn = null
} = {}) {
  if (!inputEl) return;
  inputEl.removeAttribute('list');
  inputEl.setAttribute('autocomplete', 'off');
  inputEl.setAttribute('autocorrect', 'off');
  inputEl.setAttribute('autocapitalize', 'off');
  inputEl.setAttribute('spellcheck', 'false');

  const wrap = inputEl.closest('.song-picker-wrap') || inputEl.parentElement;
  if (!wrap) return;
  wrap.classList.add('song-picker-wrap');

  const fixedList = normalizeFixedCharts(fixedCharts);
  const roundLabel = roundNo ? `R${roundNo}` : '本轮';

  let dropdown = wrap.querySelector('.sp-inline-dropdown');
  if (dropdown) dropdown.remove();
  dropdown = document.createElement('div');
  dropdown.className = 'sp-inline-dropdown';
  dropdown.hidden = true;
  wrap.appendChild(dropdown);

  let currentItems = [];
  let activeIdx = -1;
  let blurTimer = null;
  let isOpen = false;

  const openFullPicker = () => {
    hideDropdown();
    openSongPickerModal({
      title: roundNo ? `选择 ${roundLabel} 曲目` : '选择 Phigros 曲目',
      roundNo,
      fixedCharts,
      initialQuery: inputEl.value.trim(),
      currentDifficulty: getDifficulty?.() || 'IN',
      onSelect: (picked) => {
        inputEl.value = picked.song;
        if (typeof onSelect === 'function') onSelect(picked);
      }
    });
  };

  const applyPick = (entry) => {
    if (!entry) return;
    hideDropdown();
    inputEl.value = entry.song;
    if (typeof onSelect === 'function') onSelect(entry);
  };

  const updateActiveHighlight = () => {
    dropdown.querySelectorAll('.sp-dd-item').forEach((el, idx) => {
      el.classList.toggle('is-active', idx === activeIdx);
      if (idx === activeIdx) el.scrollIntoView({ block: 'nearest' });
    });
  };

  const renderDropdown = () => {
    const q = inputEl.value.trim();
    const prefDiff = getDifficulty?.() || 'IN';
    const matchedFixed = filterFixed(fixedList, q);
    const fixedNormSet = new Set(matchedFixed.map(f => normCompact(f.song)));
    const matchedOfficial = filterOfficialCharts(q, 28).filter(ch => !fixedNormSet.has(normCompact(ch.song)));

    currentItems = [];
    let html = '';

    if (matchedFixed.length > 0) {
      html += `<div class="sp-dd-group">${esc(roundLabel)} 本轮固定曲（${matchedFixed.length}）</div>`;
      for (const fc of matchedFixed) {
        const idx = currentItems.length;
        currentItems.push({
          song: fc.song,
          songId: fc.songId,
          difficulty: fc.difficulty,
          constant: fc.constant,
          allDiffs: fc.allDiffs,
          isFixed: true
        });
        html += `
          <button type="button" class="sp-dd-item is-fixed" data-dd-idx="${idx}">
            <span class="sp-dd-name">${esc(fc.song)}</span>
            <span class="sp-dd-meta">
              <span class="sp-badge-fixed">固定</span>
              <span class="sp-diff-pill diff-${fc.difficulty.toLowerCase()}">${esc(fc.difficulty)} ${Number(fc.constant || 0).toFixed(1)}</span>
            </span>
          </button>`;
      }
    }

    if (matchedOfficial.length > 0) {
      html += `<div class="sp-dd-group">官方定数库${q ? `（匹配 ${matchedOfficial.length}）` : '（输入筛选或点下方展开全部）'}</div>`;
      for (const ch of matchedOfficial) {
        const diff = pickDefaultDiff(ch.diffs, prefDiff);
        const constant = Number(ch.diffs?.[diff] ?? 0);
        const idx = currentItems.length;
        currentItems.push({
          song: ch.song,
          songId: ch.id || null,
          difficulty: diff,
          constant,
          allDiffs: ch.diffs || {},
          isFixed: false
        });
        html += `
          <button type="button" class="sp-dd-item" data-dd-idx="${idx}">
            <span class="sp-dd-name">${esc(ch.song)}</span>
            <span class="sp-dd-meta">
              <span class="sp-diff-pill diff-${diff.toLowerCase()}">${esc(diff)} ${constant.toFixed(1)}</span>
            </span>
          </button>`;
      }
    }

    if (!currentItems.length) {
      html += `<div class="sp-dd-empty">未匹配到官方曲目，可直接保留手动输入</div>`;
    }

    html += `
      <button type="button" class="sp-dd-footer" data-dd-open-all="1">
        📋 展开完整曲目清单（全部 ${getChartsDb().length} 首 + 难度直选）
      </button>`;

    dropdown.innerHTML = html;
    activeIdx = -1;
  };

  const showDropdown = () => {
    clearTimeout(blurTimer);
    renderDropdown();
    const rect = inputEl.getBoundingClientRect();
    const spaceBelow = (window.innerHeight || 800) - rect.bottom;
    const flipUp = spaceBelow < 220 && rect.top > 240;
    dropdown.classList.toggle('sp-flip-up', flipUp);
    dropdown.hidden = false;
    isOpen = true;
  };

  const hideDropdown = () => {
    clearTimeout(blurTimer);
    dropdown.hidden = true;
    isOpen = false;
    activeIdx = -1;
  };

  dropdown.addEventListener('pointerdown', e => {
    clearTimeout(blurTimer);
    // Keep input focused on desktop mouse clicks; allow native touch-scrolling on mobile
    if (e.pointerType === 'mouse') e.preventDefault();
  });

  dropdown.addEventListener('click', e => {
    const allBtn = e.target.closest('[data-dd-open-all]');
    if (allBtn) {
      openFullPicker();
      return;
    }
    const itemBtn = e.target.closest('[data-dd-idx]');
    if (!itemBtn) return;
    const entry = currentItems[Number(itemBtn.dataset.ddIdx)];
    applyPick(entry);
  });

  inputEl.addEventListener('focus', () => showDropdown());
  inputEl.addEventListener('click', () => {
    if (!isOpen) showDropdown();
  });
  inputEl.addEventListener('input', () => {
    if (!isOpen) showDropdown();
    else renderDropdown();
  });
  inputEl.addEventListener('blur', () => {
    // Delay hiding so mobile touch taps inside the dropdown register `click` cleanly
    blurTimer = setTimeout(() => hideDropdown(), 240);
  });
  inputEl.addEventListener('keydown', e => {
    if (!isOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      showDropdown();
      return;
    }
    if (!isOpen) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (currentItems.length) {
        activeIdx = (activeIdx + 1) % currentItems.length;
        updateActiveHighlight();
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (currentItems.length) {
        activeIdx = (activeIdx - 1 + currentItems.length) % currentItems.length;
        updateActiveHighlight();
      }
    } else if (e.key === 'Enter' && activeIdx >= 0 && currentItems[activeIdx]) {
      e.preventDefault();
      applyPick(currentItems[activeIdx]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      hideDropdown();
    }
  });

  if (triggerBtn) {
    triggerBtn.addEventListener('click', e => {
      e.preventDefault();
      openFullPicker();
    });
  }

  // Close dropdown on outside tap/click (auto-cleans itself once inputEl leaves the DOM)
  const onDocPointerDown = (e) => {
    if (!inputEl.isConnected) {
      document.removeEventListener('pointerdown', onDocPointerDown, true);
      return;
    }
    if (isOpen && !wrap.contains(e.target)) {
      hideDropdown();
    }
  };
  document.addEventListener('pointerdown', onDocPointerDown, true);
}
