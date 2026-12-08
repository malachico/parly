import { splitOwnerRepo, type GitHubApp } from './github.js';
import type { GitHubInstall } from './githubInstalls.js';

/** Minimal native GitHub App tools exposed to cloud agents. */
export const GITHUB_NATIVE_NAME = 'GitHub';
export const GITHUB_NATIVE_LOGO = '/github-mark.svg';
/** Maximum decoded file size (1 MB) accepted by `github_put_file`. */
export const GITHUB_PUT_FILE_MAX_BYTES = 1_000_000;
export const GITHUB_READ_TOOL_NAMES = new Set(['github_pr_diff', 'github_pr_files', 'github_list_dir', 'github_get_content']);
/** What a cloud agent is told when its GitHub tools are off, or it may only read. */
export const GITHUB_OFF = 'GitHub is not enabled for this agent: ask your owner to turn on GitHub (Parly App) in Tools settings.';
export const GITHUB_READ_ONLY = 'Read only: ask your owner to give you Write on GitHub in Tools before posting to GitHub.';
export const GITHUB_WRITE_TOOL_NAMES = new Set(['github_comment', 'github_open_pr', 'github_merge_pr', 'github_create_branch', 'github_put_file']);

const OWNER = { type: 'string' } as const;
const REPO = { type: 'string', description: 'e.g. "web", or "acme/web"' } as const;
const REF = { type: 'string', description: 'Branch, tag or SHA' } as const;

/** `github_pr_diff` and `github_pr_files` take the same arguments: which pull request. */
const PR_PARAMETERS = {
  type: 'object',
  properties: { owner: OWNER, repo: REPO, number: { type: 'integer' } },
  required: ['owner', 'repo', 'number'],
} as const;

export const GITHUB_CLOUD_TOOLS = [
  {
    name: 'github_pr_diff',
    description: "Read-only, via Parly's GitHub App: a pull request's unified diff.",
    parametersJsonSchema: PR_PARAMETERS,
  },
  {
    name: 'github_pr_files',
    description: "Read-only: a pull request's changed files and patches.",
    parametersJsonSchema: PR_PARAMETERS,
  },
  {
    name: 'github_list_dir',
    description: 'Read-only: list a repository directory, or the whole tree with recursive: true.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        owner: OWNER,
        repo: REPO,
        path: { type: 'string', description: 'Directory; default "" (root)' },
        ref: REF,
        recursive: { type: 'boolean' },
      },
      required: ['owner', 'repo'],
    },
  },
  {
    name: 'github_get_content',
    description: 'Read-only: read one file (path) or several in one call (paths), at an optional ref.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        owner: OWNER,
        repo: REPO,
        path: { type: 'string' },
        paths: { type: 'array', items: { type: 'string' } },
        ref: REF,
      },
      required: ['owner', 'repo'],
    },
  },
  {
    name: 'github_comment',
    description: 'Write: comment on an issue or pull request.',
    parametersJsonSchema: {
      type: 'object',
      properties: { owner: OWNER, repo: REPO, number: { type: 'integer' }, body: { type: 'string', description: 'Markdown' } },
      required: ['owner', 'repo', 'number', 'body'],
    },
  },
  {
    name: 'github_open_pr',
    description: 'Write: open a pull request from head into base.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        owner: OWNER,
        repo: REPO,
        title: { type: 'string' },
        head: { type: 'string', description: 'Branch with the changes' },
        base: { type: 'string', description: 'Branch to merge into, e.g. "main"' },
        body: { type: 'string', description: 'Markdown' },
        draft: { type: 'boolean' },
      },
      required: ['owner', 'repo', 'title', 'head', 'base'],
    },
  },
  {
    name: 'github_merge_pr',
    description: 'Write: merge an open pull request.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        owner: OWNER,
        repo: REPO,
        number: { type: 'integer' },
        method: { type: 'string', enum: ['merge', 'squash', 'rebase'], description: 'Default squash' },
        commitTitle: { type: 'string' },
        commitMessage: { type: 'string', description: 'Appended to the merge commit message' },
        sha: { type: 'string', description: 'Merge only if the head is still this SHA' },
      },
      required: ['owner', 'repo', 'number'],
    },
  },
  {
    name: 'github_create_branch',
    description: 'Write: create a branch from a base branch or commit SHA.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        owner: OWNER,
        repo: REPO,
        branch: { type: 'string', description: 'New branch name' },
        from: { type: 'string', description: 'Base branch or commit SHA; default "main"' },
        base: { type: 'string', description: 'Alias for from' },
        sha: { type: 'string', description: 'Explicit 40-char commit SHA to branch from' },
      },
      required: ['owner', 'repo', 'branch'],
    },
  },
  {
    name: 'github_put_file',
    description: 'Write: create or update a file on a branch.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        owner: OWNER,
        repo: REPO,
        path: { type: 'string' },
        content: { type: 'string', description: 'Base64, max 1 MB decoded' },
        message: { type: 'string', description: 'Commit message' },
        branch: { type: 'string' },
        sha: { type: 'string', description: "Existing file's blob SHA, when updating" },
      },
      required: ['owner', 'repo', 'path', 'content', 'message', 'branch'],
    },
  },
] as const;

/** Executes a native GitHub App cloud tool (`github_pr_diff`, `github_pr_files`, `github_list_dir`, `github_get_content`, `github_comment`, `github_open_pr`). */
export async function runGitHubCloudTool(
  appClient: GitHubApp,
  install: Pick<GitHubInstall, 'accountLogin' | 'repos' | 'repositorySelection'> | undefined,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  // Only the caller's own install (github_installs) authenticates; any other owner/repo gets public reads only.
  const { owner, repo } = splitOwnerRepo(String(args.owner ?? ''), String(args.repo ?? ''));
  const own =
    !!install &&
    owner.toLowerCase() === install.accountLogin.toLowerCase() &&
    ((install.repositorySelection !== 'selected' && !install.repos.length) || install.repos.some((r) => r.toLowerCase() === repo.toLowerCase()));
  const github = own ? appClient : appClient.publicOnly();
  try {
    if (name === 'github_pr_diff') {
      const data = await github.prDiff({
        owner: String(args.owner ?? ''),
        repo: String(args.repo ?? ''),
        number: Number(args.number ?? args.pull_number),
      });
      return { ok: true, whole: true, data };
    }
    if (name === 'github_pr_files') {
      const data = await github.prFiles({
        owner: String(args.owner ?? ''),
        repo: String(args.repo ?? ''),
        number: Number(args.number ?? args.pull_number),
      });
      return { ok: true, whole: true, data };
    }
    if (name === 'github_list_dir') {
      const data = await github.listDir({
        owner: String(args.owner ?? ''),
        repo: String(args.repo ?? ''),
        ...(args.path !== undefined ? { path: String(args.path) } : {}),
        ...(args.ref !== undefined ? { ref: String(args.ref) } : {}),
        ...(args.recursive !== undefined ? { recursive: Boolean(args.recursive) } : {}),
      });
      return { ok: true, whole: true, data };
    }
    if (name === 'github_get_content') {
      const paths = Array.isArray(args.paths) ? args.paths.map((p) => String(p)).filter((p) => p.trim().length > 0) : undefined;
      const data = await github.getContent({
        owner: String(args.owner ?? ''),
        repo: String(args.repo ?? ''),
        ...(args.path !== undefined ? { path: String(args.path) } : {}),
        ...(paths?.length ? { paths } : {}),
        ...(args.ref !== undefined ? { ref: String(args.ref) } : {}),
      });
      return { ok: true, whole: true, data };
    }
    if (name === 'github_comment') {
      const data = await github.comment({
        owner: String(args.owner ?? ''),
        repo: String(args.repo ?? ''),
        number: Number(args.number ?? args.issue_number ?? args.pull_number),
        body: String(args.body ?? ''),
      });
      return { ok: true, data };
    }
    if (name === 'github_open_pr') {
      const data = await github.openPr({
        owner: String(args.owner ?? ''),
        repo: String(args.repo ?? ''),
        title: String(args.title ?? ''),
        head: String(args.head ?? ''),
        base: String(args.base ?? ''),
        ...(args.body !== undefined ? { body: String(args.body) } : {}),
        ...(args.draft !== undefined ? { draft: Boolean(args.draft) } : {}),
      });
      return { ok: true, data };
    }
    if (name === 'github_merge_pr') {
      const methodVal = args.method ?? args.merge_method;
      const titleVal = args.commitTitle ?? args.commit_title;
      const msgVal = args.commitMessage ?? args.commit_message;
      const data = await github.mergePr({
        owner: String(args.owner ?? ''),
        repo: String(args.repo ?? ''),
        number: Number(args.number ?? args.pull_number),
        ...(methodVal !== undefined ? { method: String(methodVal) } : {}),
        ...(titleVal !== undefined ? { commitTitle: String(titleVal) } : {}),
        ...(msgVal !== undefined ? { commitMessage: String(msgVal) } : {}),
        ...(args.sha !== undefined ? { sha: String(args.sha) } : {}),
      });
      return { ok: true, data };
    }
    if (name === 'github_create_branch') {
      const fromVal = args.from ?? args.base ?? args.base_ref ?? args.ref;
      const data = await github.createBranch({
        owner: String(args.owner ?? ''),
        repo: String(args.repo ?? ''),
        branch: String(args.branch ?? args.new_branch ?? ''),
        ...(fromVal !== undefined ? { from: String(fromVal) } : {}),
        ...(args.sha !== undefined ? { sha: String(args.sha) } : {}),
      });
      return { ok: true, data };
    }
    if (name === 'github_put_file') {
      const contentVal = args.content ?? args.contentBase64;
      const data = await github.putFile({
        owner: String(args.owner ?? ''),
        repo: String(args.repo ?? ''),
        path: String(args.path ?? ''),
        ...(contentVal !== undefined ? { content: String(contentVal) } : {}),
        message: String(args.message ?? ''),
        branch: String(args.branch ?? ''),
        ...(args.sha !== undefined ? { sha: String(args.sha) } : {}),
      });
      return { ok: true, data };
    }
    return { ok: false, error: `No GitHub tool ${name}` };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}
