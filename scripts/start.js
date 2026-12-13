// Starts the app, clearing ELECTRON_RUN_AS_NODE: Electron-based terminals (VS Code, T3 Code) export it, and it makes electron.exe act as plain Node.
const { spawn } = require('child_process');
const electron = require('electron');
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, ['.', ...process.argv.slice(2)], { stdio: 'inherit', env, cwd: require('path').join(__dirname, '..') });
child.on('exit', (code) => process.exit(code ?? 0));
