// Runs the investigating agent headless. Restricted mode confines its file tools to the workspace and
// drops every code-running tool except the test runner; there is no web tool and no MCP server.

import { spawn } from 'node:child_process';
import { scrubbedEnv } from './workspace.ts';

export interface AgentTurn {
  text: string;
  sessionId: string;
  costUsd: number;
  deniedTools: string[];
  error?: string;
}

export interface AgentRunner {
  run(prompt: string, options: { cwd: string; resume?: string }): Promise<AgentTurn>;
}

export interface ClaudeOptions {
  model: string;
  budgetUsd: number;
  timeoutMs: number;
}

export function claudeAgent(options: ClaudeOptions): AgentRunner {
  return {
    run(prompt, { cwd, resume }) {
      const args = [
        '-p',
        prompt,
        '--restricted',
        '--tools',
        'Read,Edit,Write,Grep,Glob,Bash',
        '--allowedTools',
        'Bash(npx vitest:*)',
        '--strict-mcp-config',
        '--permission-mode',
        'acceptEdits',
        '--output-format',
        'json',
        '--model',
        options.model,
        '--max-budget-usd',
        String(options.budgetUsd),
        ...(resume ? ['--resume', resume] : []),
      ];
      return new Promise((resolve) => {
        const child = spawn('claude', args, { cwd, env: scrubbedEnv(process.env, ['ANTHROPIC_API_KEY']), stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '';
        let err = '';
        child.stdout.on('data', (d) => (out += d));
        child.stderr.on('data', (d) => (err += d));
        const timer = setTimeout(() => child.kill('SIGTERM'), options.timeoutMs);
        child.on('close', (code) => {
          clearTimeout(timer);
          try {
            const json = JSON.parse(out) as {
              result?: string;
              session_id: string;
              total_cost_usd?: number;
              is_error?: boolean;
              permission_denials?: { tool_name: string; tool_input?: { command?: string } }[];
            };
            resolve({
              text: json.result ?? '',
              sessionId: json.session_id,
              costUsd: json.total_cost_usd ?? 0,
              deniedTools: (json.permission_denials ?? []).map((d) => (d.tool_input?.command ? `${d.tool_name}: ${d.tool_input.command}` : d.tool_name)),
              ...(json.is_error ? { error: json.result ?? 'agent reported an error' } : {}),
            });
          } catch {
            resolve({ text: '', sessionId: resume ?? '', costUsd: 0, deniedTools: [], error: `claude exited ${code}: ${(err || out).slice(0, 400)}` });
          }
        });
      });
    },
  };
}
