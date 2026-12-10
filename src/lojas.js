// Lojas das três redes: as de retirada do Carrefour e as do Atacadão (uma
// consulta cada, na hora) e os clubes do Sam's Club (uma busca por região, ~40 s; guardada 7 dias em
// dados/lojas-sams.json). Se o Sam's falhar, usa a última lista guardada; sem
// nenhuma, segue sem o Sam's. Se o Atacadão falhar, segue sem ele.
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Carrefour } from './carrefour.js';
import { Atacadao } from './atacadao.js';

const DADOS = join(dirname(fileURLToPath(import.meta.url)), '..', 'dados');
const CACHE_SAMS = join(DADOS, 'lojas-sams.json');
const VALIDADE_SAMS = 7 * 24 * 3600_000;

export async function clubesSams({ pausaMs = 500, log = console.log, forcar = false } = {}) {
  const guardado = existsSync(CACHE_SAMS) ? JSON.parse(await readFile(CACHE_SAMS, 'utf8')) : null;
  if (!forcar && guardado && Date.now() - new Date(guardado.em) < VALIDADE_SAMS) return guardado.lojas;
  try {
    log("Buscando os clubes do Sam's Club (uma vez por semana, ~40 s)...");
    const lojas = await new Carrefour({ rede: 'sams', pausaMs }).lojasDeRetirada();
    await mkdir(DADOS, { recursive: true });
    await writeFile(CACHE_SAMS, JSON.stringify({ em: new Date().toISOString(), lojas }));
    return lojas;
  } catch (erro) {
    log(`  ! Não deu para buscar os clubes do Sam's Club (${erro.message})${guardado ? '; usando a lista guardada' : ''}`);
    return guardado?.lojas ?? [];
  }
}

async function lojasAtacadao({ pausaMs, log }) {
  try {
    return await new Atacadao({ pausaMs, log }).lojasDeRetirada();
  } catch (erro) {
    log(`  ! Não deu para buscar as lojas do Atacadão (${erro.message})`);
    return []; // as já marcadas continuam em config.json
  }
}

/** Todas as lojas: Carrefour, Sam's Club e Atacadão. Cada uma tem `id`, `nome`, `rede`. */
export async function todasAsLojas({ pausaMs = 500, log = console.log } = {}) {
  const carrefour = (await new Carrefour({ pausaMs }).lojasDeRetirada()).map((l) => ({ ...l, rede: 'carrefour' }));
  return [...carrefour, ...(await clubesSams({ pausaMs, log })), ...(await lojasAtacadao({ pausaMs, log }))];
}
