/**
 * mock-agent: dev/QA stand-in for the agent CLIs (ARCHITECTURE §7).
 *
 *   mock-agent acp --as <provider> [--backend <BackendId>] [--login]
 *   mock-agent claude-tui [claude flags]          fake interactive claude (PTY)
 *   mock-agent fake-hub                           stand-in hub MCP server (stdio)
 *   mock-agent scenarios                          list scenario names
 *
 * Env: MOCK_SPEED (0 = no delays, 1 = realistic), MOCK_SCENARIO (default scenario),
 * MOCK_STATE_DIR (session store), MOCK_AUTH=expired, MOCK_LOG (gate-violation log, claude-tui).
 */
import { MockAcpAgent } from './acp/agent.ts';
import { extensions } from './acp/extensions.ts';
import { personaFor } from './personas.ts';
import { loadScenarios } from './scenarios.ts';

function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  if (i >= 0) return argv[i + 1];
  return argv.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
}

async function main(argv: string[]): Promise<void> {
  const cmd = argv[0];
  if (cmd === 'fake-hub') {
    const { runFakeHub } = await import('./hub/fakeHub.ts');
    runFakeHub({ input: process.stdin, output: process.stdout }).onClose = () => process.exit(0);
    return;
  }
  if (cmd === 'acp') {
    const persona = personaFor(arg(argv, '--as') ?? '', arg(argv, '--backend'));
    if (argv.includes('--login') || (persona.provider === 'minimax' && argv.includes('login'))) {
      // Terminal login method without the browser.
      const agent = new MockAcpAgent({ persona, input: process.stdin, output: process.stdout });
      agent.signIn();
      process.stdout.write(`Signed in to ${persona.agentInfo.title} (mock). You can close this terminal.\n`);
      process.exit(0);
    }
    new MockAcpAgent({
      persona,
      input: process.stdin,
      output: process.stdout,
      extensions,
    });
    return;
  }
  if (cmd === 'scenarios') {
    for (const s of loadScenarios().values()) process.stdout.write(`${s.name.padEnd(18)} ${s.summary}\n`);
    return;
  }
  if (cmd === 'claude-tui' && argv[1] === 'auth') {
    // One account for both Claude backends, as with the real CLI.
    new MockAcpAgent({
      persona: personaFor('claude'),
      input: process.stdin,
      output: process.stdout,
    }).signIn();
    process.stdout.write('Signed in to Claude Code (mock). You can close this terminal.\n');
    process.exit(0);
  }
  if (cmd === 'claude-tui') {
    const { runClaudeTui } = await import('./tui/claude-tui.ts');
    await runClaudeTui(argv.slice(1));
    return;
  }
  process.stderr.write('usage: mock-agent acp --as <provider> [--backend <id>] | claude-tui | scenarios\n');
  process.exit(2);
}

main(process.argv.slice(2)).catch((e) => {
  process.stderr.write(`mock-agent: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
