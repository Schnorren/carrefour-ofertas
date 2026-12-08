// Abre um arquivo ou endereço no navegador (Windows, WSL, Linux ou Mac).
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

export function abrirNoNavegador(alvo) {
  const wsl = existsSync('/proc/version') && /microsoft/i.test(readFileSync('/proc/version', 'utf8'));
  if (wsl) {
    const caminho = /^https?:/.test(alvo) ? alvo : execFileSync('wslpath', ['-w', alvo]).toString().trim();
    spawn('explorer.exe', [caminho], { detached: true, stdio: 'ignore' }).unref();
  } else if (process.platform === 'win32') {
    spawn('cmd', ['/c', 'start', '""', alvo], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref();
  } else {
    const p = spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [alvo], { detached: true, stdio: 'ignore' });
    p.on('error', () => console.log(`Abra no navegador: ${alvo}`));
    p.unref();
  }
}
