#!/usr/bin/env node
// Abre dados/ofertas.html no navegador. (Para escolher e carregar lojas
// pela tela, use npm start.)
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { abrirNoNavegador } from './navegador.js';

const arquivo = join(dirname(fileURLToPath(import.meta.url)), '..', 'dados', 'ofertas.html');
if (!existsSync(arquivo)) {
  console.error('Ainda não há dados. Rode antes: npm start (e escolha as lojas) ou npm run varrer');
  process.exit(1);
}
abrirNoNavegador(arquivo);
console.log(`Abrindo ${arquivo}`);
