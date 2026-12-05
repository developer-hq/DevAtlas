// Standalone hook script invoked by `agy`'s session-only `title` command hook.
// Reads the hook JSON from stdin and emits one OSC-friendly marker line on stdout.
let input = '';
try {
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    input += chunk;
  });
  process.stdin.on('end', () => {
    try {
      let data = {};
      try {
        data = JSON.parse(input) || {};
      } catch {
        data = {};
      }
      const convId = process.argv[2] || '';
      const cid = data.conversation_id || data.session_id || '';
      const state = data.agent_state || '';
      process.stdout.write(`DEVATLAS_AGY|${convId}|${cid}|${state}\n`);
    } catch {}
    process.exit(0);
  });
} catch {
  process.exit(0);
}
