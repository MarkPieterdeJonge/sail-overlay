// Starts the Vite dev server, then launches Electron pointing at it.
const { spawn } = require('node:child_process');
const path = require('node:path');

(async () => {
  const { createServer } = await import('vite');
  const server = await createServer({ configFile: path.join(__dirname, '..', 'vite.config.ts') });
  await server.listen();
  const url = `http://localhost:${server.config.server.port}`;
  console.log('Vite dev server at', url);
  const electron = require('electron'); // resolves to the binary path
  const child = spawn(electron, ['.'], {
    cwd: path.join(__dirname, '..'),
    stdio: 'inherit',
    env: { ...process.env, VITE_DEV_SERVER_URL: url },
  });
  child.on('close', async (code) => {
    await server.close();
    process.exit(code ?? 0);
  });
})();
