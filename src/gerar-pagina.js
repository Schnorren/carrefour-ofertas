// Gera dados/ofertas.html: a tela de filtros com os dados embutidos,
// para abrir com dois cliques, sem servidor. O cálculo das promoções
// (src/normalizar.js) vai junto, para a tela calcular cada loja.
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = dirname(fileURLToPath(import.meta.url));
const MODELO = join(SRC, '..', 'web', 'ofertas.html');

export async function gerarPagina(dados) {
  const modelo = await readFile(MODELO, 'utf8');
  const calculo = (await readFile(join(SRC, 'normalizar.js'), 'utf8')).replace(/^export /gm, '');
  // "<" escapado para o JSON não fechar a tag <script> por acidente.
  const json = JSON.stringify(dados).replace(/</g, '\\u003c');
  return modelo
    .replace('/*__CALCULO__*/', () => calculo)
    .replace('/*__DADOS__*/null', () => json);
}
