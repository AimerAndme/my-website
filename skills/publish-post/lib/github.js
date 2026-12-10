// GitHub Contents API 客户端。认证顺序：
// 1. 环境变量 GH_TOKEN 或 GITHUB_TOKEN；
// 2. 本机已登录的 gh（用 gh api 发请求）；
// 3. 都没有 → AuthError（退出码 3）。
// 任何情况下都不读取、不打印、不写入令牌本体。
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);

export class AuthError extends Error {
  constructor() {
    super('没有可用的 GitHub 认证');
    this.code = 'NO_AUTH';
  }
}

export class ApiError extends Error {
  constructor(status, message, body) {
    super(`GitHub API ${status}: ${message}`);
    this.status = status;
    this.body = body;
  }
}

function redact(text) {
  return String(text ?? '')
    .replace(/gh[pousr]_[A-Za-z0-9]{20,}/g, 'gh*_REDACTED')
    .replace(/github_pat_[A-Za-z0-9_]{20,}/g, 'pat_REDACTED')
    .replace(/(Authorization:\s*Bearer\s+)\S+/gi, '$1REDACTED');
}

// execFile 的异步形态不支持 options.input，stdin 要自己写。
function execWithStdin(cmd, args, input, { maxBuffer, timeoutMs = 120_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { env: process.env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) { settled = true; child.kill('SIGKILL'); reject(new Error(`${cmd} 超时（${timeoutMs}ms）`)); }
    }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d; if (stdout.length > maxBuffer) child.kill('SIGKILL'); });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => {
      if (!settled) { settled = true; clearTimeout(timer); reject(e); }
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(Object.assign(new Error(`${cmd} 退出码 ${code}`), { code, stderr, stdout }));
    });
    child.stdin.on('error', () => { /* EPIPE：进程提前退出时忽略 */ });
    if (input) child.stdin.write(input);
    child.stdin.end();
  });
}

export class GitHubClient {
  constructor({ owner, repo, fetchImpl, mode, token, ghPath = 'gh', apiBase = 'https://api.github.com' }) {
    this.owner = owner;
    this.repo = repo;
    this.fetch = fetchImpl || globalThis.fetch.bind(globalThis);
    this.mode = mode; // 'token' | 'gh'
    this.token = token;
    this.ghPath = ghPath;
    this.apiBase = apiBase;
    if (mode !== 'token' && mode !== 'gh') throw new Error(`unknown mode ${mode}`);
  }

  static create({ owner, repo, fetchImpl, env = process.env, ghPath = 'gh' }) {
    const token = env.GH_TOKEN || env.GITHUB_TOKEN;
    if (token) return new GitHubClient({ owner, repo, fetchImpl, mode: 'token', token, ghPath });
    return new GitHubClient({ owner, repo, fetchImpl, mode: 'gh', ghPath });
  }

  /** 探测可用的认证方式，没有则抛 AuthError */
  static async detect({ env = process.env, fetchImpl, owner, repo }) {
    const token = env.GH_TOKEN || env.GITHUB_TOKEN;
    if (token) return new GitHubClient({ owner, repo, fetchImpl, mode: 'token', token });
    try {
      const { stdout } = await execFileP('gh', ['auth', 'status', '--hostname', 'github.com'], { env });
      if (/✓|logged in/i.test(stdout)) {
        return new GitHubClient({ owner, repo, fetchImpl, mode: 'gh' });
      }
      throw new AuthError();
    } catch (e) {
      if (e instanceof AuthError) throw e;
      throw new AuthError();
    }
  }

  async request(method, path, body) {
    if (this.mode === 'token') {
      const res = await this.fetch(`${this.apiBase}${path}`, {
        method,
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${this.token}`,
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'publish-post-skill',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { json = { message: text }; }
      if (!res.ok) {
        throw new ApiError(res.status, json?.message || text.slice(0, 200), json);
      }
      return json;
    }
    // gh api 模式：stdin 传 JSON body。307 时 gh 无法重放 stdin，自己跟 Location 重定向。
    let target = path.replace(/^\//, '');
    for (let hop = 0; hop < 3; hop++) {
      const args = ['api', '--method', method, '--input', '-', '--include', target];
      let out;
      try {
        out = await execWithStdin(this.ghPath, args, body === undefined ? '' : JSON.stringify(body), {
          maxBuffer: 64 * 1024 * 1024,
        });
      } catch (e) {
        // gh 以非零退出时，真实状态在 stderr（“gh: Not Found (HTTP 404)”），
        // Location 头在 --include 的 stdout 里（307 重定向，gh 无法重放 stdin）。
        const so = String(e.stdout || '');
        const statusMatch = /HTTP (\d{3})/.exec(`${e.stderr || ''}\n${so}`);
        const status = statusMatch ? Number(statusMatch[1]) : (e.code === 'ENOENT' ? 127 : 500);
        const location = /^location:\s*(\S+)$/im.exec(so)?.[1];
        if (status >= 300 && status < 400 && location) {
          let next = location;
          try {
            const u = new URL(location);
            if (u.origin === 'https://api.github.com') next = u.pathname + u.search;
          } catch { /* 保持原样 */ }
          target = next.replace(/^\//, '');
          continue;
        }
        throw new ApiError(status, redact(e.stderr || e.message));
      }
      const { stdout } = out;
      const statusMatch = /^HTTP\/[\d.]+\s+(\d+)/.exec(stdout);
      const status = statusMatch ? Number(statusMatch[1]) : 200;
      const location = /^location:\s*(\S+)$/im.exec(stdout)?.[1];
      if (status >= 300 && status < 400 && location) {
        let next = location;
        try {
          const u = new URL(location);
          if (u.origin === 'https://api.github.com') next = u.pathname + u.search;
        } catch { /* 保持原样 */ }
        target = next.replace(/^\//, '');
        continue;
      }
      // gh --include 把响应头和 JSON 一起输出
      const bodyStart = stdout.indexOf('\r\n\r\n') !== -1 ? stdout.indexOf('\r\n\r\n') + 4 : stdout.indexOf('\n\n') + 2;
      const jsonText = stdout.slice(bodyStart).trim();
      if (status >= 400) {
        let msg = jsonText.slice(0, 200);
        try { msg = JSON.parse(jsonText).message || msg; } catch { /* plain */ }
        throw new ApiError(status, msg);
      }
      try { return jsonText ? JSON.parse(jsonText) : null; } catch { return null; }
    }
    throw new ApiError(508, '重定向次数过多');
  }

  async getRepo() {
    return this.request('GET', `/repos/${this.owner}/${this.repo}`);
  }

  async getDefaultBranch() {
    const repo = await this.getRepo();
    return repo.default_branch;
  }

  /** 检查令牌对仓库是否有写权限（只读探测，不写任何东西） */
  async checkWritePermission() {
    const repo = await this.getRepo();
    const perm = repo.permissions;
    if (perm && !perm.push && !perm.maintain && !perm.admin) {
      throw new Error('当前认证对这个仓库没有写权限（需要 Contents 读写）');
    }
    return true;
  }

  /**
   * 读一个文件。404 返回 { exists: false }。
   * 返回 { exists, content(文本), sha, path }
   */
  async getContent(path, ref) {
    const q = ref ? `?ref=${encodeURIComponent(ref)}` : '';
    let json;
    try {
      json = await this.request('GET', `/repos/${this.owner}/${this.repo}/contents/${path}${q}`);
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 409)) return { exists: false };
      throw e;
    }
    if (!json || json.type !== 'file' || typeof json.content !== 'string') {
      return { exists: false };
    }
    return {
      exists: true,
      content: Buffer.from(json.content.replace(/\n/g, ''), 'base64').toString('utf8'),
      sha: json.sha,
      path: json.path,
    };
  }

  /** 上传/更新一个文件。返回 { commitSha, htmlUrl } */
  async putContent(path, { content, message, branch, sha }) {
    const body = {
      message,
      content: Buffer.from(content, 'utf8').toString('base64'),
    };
    if (branch) body.branch = branch;
    if (sha) body.sha = sha;
    const json = await this.request('PUT', `/repos/${this.owner}/${this.repo}/contents/${path}`, body);
    const commitSha = json?.commit?.sha || null;
    const fileSha = json?.content?.sha || null;
    return { commitSha, fileSha, htmlUrl: json?.content?.html_url || null };
  }

  async putBinary(path, { bytes, message, branch, sha }) {
    const body = {
      message,
      content: Buffer.from(bytes).toString('base64'),
    };
    if (branch) body.branch = branch;
    if (sha) body.sha = sha;
    const json = await this.request('PUT', `/repos/${this.owner}/${this.repo}/contents/${path}`, body);
    return {
      commitSha: json?.commit?.sha || null,
      fileSha: json?.content?.sha || null,
      htmlUrl: json?.content?.html_url || null,
    };
  }

  async deleteContent(path, { message, branch, sha }) {
    const body = { message, sha };
    if (branch) body.branch = branch;
    return this.request('DELETE', `/repos/${this.owner}/${this.repo}/contents/${path}`, body);
  }

  /** 某个 commit 的 Actions 运行（用于确认上线时发现构建失败） */
  async getRunsForHead(headSha) {
    const json = await this.request(
      'GET',
      `/repos/${this.owner}/${this.repo}/actions/runs?head_sha=${encodeURIComponent(headSha)}&per_page=10`,
    );
    return (json?.workflow_runs || []).map((r) => ({
      id: r.id,
      name: r.name,
      status: r.status,
      conclusion: r.conclusion,
      htmlUrl: r.html_url,
    }));
  }
}

export { redact };
