import { config } from './config.js';

export type Issue = { number: number; title: string; url: string; created_at: string; user: string };

/** GITHUB_TOKEN_<DONO> quando houver (token fine-grained é de um dono só); senão, o GITHUB_TOKEN. */
function tokenFor(repo: string): string {
  const owner = repo.split('/')[0].toUpperCase().replace(/[^A-Z0-9]/g, '_');
  return process.env[`GITHUB_TOKEN_${owner}`]?.trim() || config.bot.githubToken;
}

async function call<T>(method: 'GET' | 'POST', repo: string, path: string, body?: unknown): Promise<T> {
  path = `/repos/${repo}${path}`;
  const response = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${tokenFor(repo)}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'whatsapp-mcp-robo',
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`GitHub respondeu ${response.status} em ${path}: ${text.slice(0, 200)}`);
  }
  return JSON.parse(text) as T;
}

const LABEL = 'pendencia';

export async function createIssue(repo: string, title: string, body: string): Promise<Issue> {
  const row = await call<Record<string, any>>('POST', repo, '/issues', { title, body, labels: [LABEL] });
  return { number: row.number, title: row.title, url: row.html_url, created_at: row.created_at, user: row.user?.login ?? '' };
}

/**
 * Etiqueta "implementar": o workflow do repositório põe o Claude Code pra fazer e subir. Vai num
 * segundo passo (não na criação) pra disparar um único evento `labeled`.
 */
export async function requestImplementation(repo: string, issueNumber: number): Promise<void> {
  await call('POST', repo, `/issues/${issueNumber}/labels`, { labels: ['implementar'] });
}

/** Pendências abertas (issues com a etiqueta), mais antigas primeiro. */
export async function openIssues(repo: string): Promise<Issue[]> {
  const rows = await call<Array<Record<string, any>>>(
    'GET',
    repo,
    `/issues?state=open&labels=${LABEL}&sort=created&direction=asc&per_page=50`,
  );
  return rows
    .filter((row) => !row.pull_request)
    .map((row) => ({ number: row.number, title: row.title, url: row.html_url, created_at: row.created_at, user: row.user?.login ?? '' }));
}
