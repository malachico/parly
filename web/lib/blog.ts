/**
 * Parly blog posts. Each post lives in lib/blog/posts/<slug>.ts and is imported here explicitly.
 * Rendered at /blog and /blog/<slug>; indexed in sitemap.ts, llms.txt and /blog/rss.xml.
 */

import agentsMdVsClaudeMd from './blog/posts/agents-md-vs-claude-md';
import aiCodeReviewSecondAgent from './blog/posts/ai-code-review-second-agent';
import aiCodingAgentPromptInjection from './blog/posts/ai-coding-agent-prompt-injection';
import claudeCodeMcpEvents from './blog/posts/claude-code-mcp-events';
import claudeCodeSubagents from './blog/posts/claude-code-subagents';
import codexClaudeCodeUsageLimits from './blog/posts/codex-claude-code-usage-limits';
import handOffWorkBetweenAiCodingAgents from './blog/posts/hand-off-work-between-ai-coding-agents';
import codingAgentsInSlack from './blog/posts/coding-agents-in-slack';
import controlClaudeCodeFromYourPhone from './blog/posts/control-claude-code-from-your-phone';
import introducingTheParlyBlog from './blog/posts/introducing-the-parly-blog';
import manageMultipleAiCodingAgents from './blog/posts/manage-multiple-ai-coding-agents';
import parallelCodingAgentsGitWorktrees from './blog/posts/parallel-coding-agents-git-worktrees';
import scheduleClaudeCodeTasks from './blog/posts/schedule-claude-code-tasks';

export type Post = {
  slug: string;
  title: string;
  description: string;
  /** Publication date, YYYY-MM-DD. */
  date: string;
  author: string;
  tags: string[];
  /** Markdown. */
  body: string;
};

/** All posts, newest first. Keep this list sorted by date when adding a post. */
export const POSTS: Post[] = [
  scheduleClaudeCodeTasks,
  claudeCodeSubagents,
  claudeCodeMcpEvents,
  aiCodingAgentPromptInjection,
  codexClaudeCodeUsageLimits,
  handOffWorkBetweenAiCodingAgents,
  codingAgentsInSlack,
  agentsMdVsClaudeMd,
  manageMultipleAiCodingAgents,
  controlClaudeCodeFromYourPhone,
  aiCodeReviewSecondAgent,
  parallelCodingAgentsGitWorktrees,
  introducingTheParlyBlog,
];

/** Finds a blog post by its slug. */
export const post = (slug: string): Post | undefined => POSTS.find((p) => p.slug === slug);
