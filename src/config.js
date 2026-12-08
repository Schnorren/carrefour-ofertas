// config.json: todas as lojas de retirada do site, cada uma com "carregar"
// (true = entra na varredura), mais os CEPs de entrega escolhidos.
//
//   { "lojas": [{ "id", "nome", "cidade", "uf", "endereco", "carregar" }],
//     "ceps": ["01310100"] }
//
// A lista é sincronizada com o site (lojas novas entram com carregar=false,
// as que fecharam saem); a tela (npm start) e o npm run varrer gravam a escolha.
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CONFIG = join(dirname(fileURLToPath(import.meta.url)), '..', 'config.json');

const simples = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export async function lerConfig() {
  const c = existsSync(CONFIG) ? JSON.parse(await readFile(CONFIG, 'utf8')) : {};
  return { lojas: Array.isArray(c.lojas) ? c.lojas : [], ceps: Array.isArray(c.ceps) ? c.ceps.map(String) : [] };
}

export async function gravarConfig(config) {
  const lojas = [...config.lojas].sort((a, b) => `${a.uf}|${a.cidade}|${a.nome}`.localeCompare(`${b.uf}|${b.cidade}|${b.nome}`, 'pt-BR'));
  await writeFile(CONFIG, JSON.stringify({ lojas, ceps: config.ceps ?? [] }, null, 2) + '\n');
}

/** Nomes das lojas marcadas para carregar (aceita o formato antigo: lista de nomes). */
export const lojasMarcadas = (config) =>
  config.lojas.filter((l) => typeof l === 'string' || l.carregar).map((l) => (typeof l === 'string' ? l : l.nome));

/**
 * Junta a lista do site (de lojasDeRetirada) com a marcação do config.json.
 * `marcar` (opcional): ids que passam a ser exatamente os marcados.
 */
export function sincronizar(config, doSite, marcar = null) {
  const antes = new Map();
  for (const l of config.lojas) {
    if (typeof l === 'string') antes.set(`nome:${simples(l)}`, true); // formato antigo
    else {
      antes.set(l.id, !!l.carregar);
      antes.set(`nome:${simples(l.nome)}`, !!l.carregar);
    }
  }
  const lojas = doSite.map((l) => ({
    id: l.id,
    nome: l.nome,
    cidade: l.city,
    uf: l.state,
    endereco: `${l.street.trim()}, ${l.neighborhood.trim()}`,
    carregar: marcar ? marcar.includes(l.id) : (antes.get(l.id) ?? antes.get(`nome:${simples(l.nome)}`) ?? antes.get(`nome:${simples(l.name)}`) ?? false),
  }));
  return { lojas, ceps: config.ceps ?? [] };
}
