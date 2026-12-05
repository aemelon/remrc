/**
 * GitHub Live Data Sync (Instant Read & Direct Commit)
 *
 * Why GitHub Contents API / Raw URL?
 * GitHub Pages static rebuilds take 30–90 seconds after a push.
 * By reading data/tournament.json directly from GitHub Raw / Contents API with cache-busting,
 * the live scoreboard reflects WeChat Bridge or Admin commits in 2–5 seconds!
 */

const STORAGE_KEY = 'remrc_github_config_v1';

export function detectGithubFromLocation() {
  try {
    const host = window.location.hostname || '';
    const pathParts = (window.location.pathname || '').split('/').filter(Boolean);
    if (host.endsWith('.github.io')) {
      const owner = host.replace('.github.io', '');
      const repo = pathParts[0] || `${owner}.github.io`;
      return { owner, repo, branch: 'main', path: 'data/tournament.json' };
    }
  } catch (_) {}
  return { owner: '', repo: '', branch: 'main', path: 'data/tournament.json' };
}

export function loadGithubConfig() {
  const detected = detectGithubFromLocation();
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    return {
      owner: saved.owner ?? detected.owner,
      repo: saved.repo ?? detected.repo,
      branch: saved.branch || detected.branch || 'main',
      path: saved.path || 'data/tournament.json',
      token: saved.token || '',
      pollSeconds: Number(saved.pollSeconds || 10)
    };
  } catch (_) {
    return { ...detected, token: '', pollSeconds: 10 };
  }
}

export function saveGithubConfig(cfg) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({
    owner: (cfg.owner || '').trim(),
    repo: (cfg.repo || '').trim(),
    branch: (cfg.branch || 'main').trim(),
    path: (cfg.path || 'data/tournament.json').trim(),
    token: (cfg.token || '').trim(),
    pollSeconds: Math.max(5, Number(cfg.pollSeconds || 10))
  }));
}

function encodeBase64Utf8(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function decodeBase64Utf8(b64) {
  const binary = atob(b64.replace(/\s/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/**
 * Fetch the latest tournament.json.
 * Order of preference:
 * 1. If GitHub owner/repo + token configured -> GitHub Contents API (zero CDN lag!)
 * 2. If GitHub owner/repo configured -> raw.githubusercontent.com with cache-buster
 * 3. Fallback -> local ./data/tournament.json
 */
export async function fetchLiveTournament(cfg = loadGithubConfig()) {
  const ts = Date.now();

  if (cfg.owner && cfg.repo && cfg.token) {
    try {
      const apiUrl = `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/contents/${cfg.path}?ref=${encodeURIComponent(cfg.branch)}&_t=${ts}`;
      const res = await fetch(apiUrl, {
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${cfg.token}`
        },
        cache: 'no-store'
      });
      if (res.ok) {
        const meta = await res.json();
        const data = JSON.parse(decodeBase64Utf8(meta.content));
        return { data, sha: meta.sha, source: `GitHub API (${cfg.owner}/${cfg.repo})` };
      }
    } catch (_) {}
  }

  if (cfg.owner && cfg.repo) {
    try {
      const rawUrl = `https://raw.githubusercontent.com/${cfg.owner}/${cfg.repo}/${encodeURIComponent(cfg.branch)}/${cfg.path}?_t=${ts}`;
      const res = await fetch(rawUrl, { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        return { data, sha: null, source: `GitHub Raw (${cfg.owner}/${cfg.repo})` };
      }
    } catch (_) {}
  }

  const localRes = await fetch(`./data/tournament.json?_t=${ts}`, { cache: 'no-store' });
  if (!localRes.ok) throw new Error(`加载 tournament.json 失败 (${localRes.status})`);
  const data = await localRes.json();
  return { data, sha: null, source: 'Local / GitHub Pages' };
}

/**
 * Commit updated tournament.json directly to GitHub repo via REST API.
 */
export async function commitTournamentToGithub(tournamentData, commitMessage, cfg = loadGithubConfig()) {
  if (!cfg.owner || !cfg.repo || !cfg.token) {
    throw new Error('请先在「管理台 → GitHub 同步」填写 Repo 拥有者、仓库名与 Personal Access Token');
  }

  const apiUrl = `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/contents/${cfg.path}`;
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${cfg.token}`,
    'Content-Type': 'application/json'
  };

  // Get latest SHA to avoid 409 conflict
  let sha = null;
  const getRes = await fetch(`${apiUrl}?ref=${encodeURIComponent(cfg.branch)}&_t=${Date.now()}`, {
    headers,
    cache: 'no-store'
  });
  if (getRes.ok) {
    const current = await getRes.json();
    sha = current.sha;
  }

  tournamentData.meta = tournamentData.meta || {};
  tournamentData.meta.updatedAt = new Date().toISOString();
  tournamentData.meta.revision = Number(tournamentData.meta.revision || 0) + 1;

  const contentStr = JSON.stringify(tournamentData, null, 2);
  const body = {
    message: commitMessage || `chore(scores): update tournament data rev.${tournamentData.meta.revision}`,
    content: encodeBase64Utf8(contentStr),
    branch: cfg.branch
  };
  if (sha) body.sha = sha;

  const putRes = await fetch(apiUrl, {
    method: 'PUT',
    headers,
    body: JSON.stringify(body)
  });

  if (!putRes.ok) {
    const errText = await putRes.text();
    throw new Error(`GitHub 写入失败 (${putRes.status}): ${errText.slice(0, 220)}`);
  }

  const result = await putRes.json();
  return {
    sha: result.content?.sha,
    commitUrl: result.commit?.html_url
  };
}
