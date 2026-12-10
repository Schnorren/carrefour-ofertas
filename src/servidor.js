#!/usr/bin/env node
// Servidor local da tela: npm start → http://localhost:3210
//
// Serve a tela com os dados atuais e deixa escolher as lojas pela própria
// tela (botão "Lojas"): lista as lojas de retirada do Carrefour, os clubes do
// Sam's Club e as lojas do Atacadão do Brasil todo (e aceita CEPs de entrega do Carrefour), e
// "Carregar" roda src/varrer.js com as novas, mantendo
// as que já estavam carregadas. Uma varredura por vez. Só escuta em 127.0.0.1.

import http from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatarCep } from './carrefour.js';
import { todasAsLojas } from './lojas.js';
import { converterAntigo, juntar } from './formato.js';
import { gerarPagina } from './gerar-pagina.js';
import { abrirNoNavegador } from './navegador.js';
import { gravarConfig, lerConfig, sincronizar } from './config.js';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const DADOS = join(RAIZ, 'dados');
const ARQUIVO = join(DADOS, 'produtos.json');
const PROGRESSO = join(DADOS, 'progresso.json');
const PORTA = Number(process.env.PORTA || 3210);
// Estimativas mostradas na tela, em minutos por loja (e pela passada sem CEP).
const MIN_POR_LOJA = { carrefour: 7, sams: 2, atacadao: 4 };

const lerJson = async (f, padrao) => (existsSync(f) ? JSON.parse(await readFile(f, 'utf8')) : padrao);
const lerDados = async () => (existsSync(ARQUIVO) ? converterAntigo(await lerJson(ARQUIVO)) : null);

// ---------- lojas do site (guardadas por 6 h) ----------
let cacheLojas = null;
let buscandoLojas = null; // uma busca por vez, mesmo com dois pedidos juntos
async function lojasDoSite() {
  if (cacheLojas && Date.now() - cacheLojas.em < 6 * 3600_000) return cacheLojas.lojas;
  buscandoLojas ??= (async () => {
    const lojas = await todasAsLojas({ pausaMs: 500 });
    cacheLojas = { em: Date.now(), lojas };
    await gravarConfig(sincronizar(await lerConfig(), lojas)); // config.json com todas as lojas
    return lojas;
  })().finally(() => { buscandoLojas = null; });
  return buscandoLojas;
}

// ---------- varredura (processo filho) ----------
const varredura = { rodando: false, log: [], inicio: null, fim: null, codigo: null, descricao: '' };
let filho = null;

function iniciarVarredura(argumentos, descricao) {
  Object.assign(varredura, { rodando: true, log: [], inicio: new Date().toISOString(), fim: null, codigo: null, descricao });
  filho = spawn(process.execPath, [join(RAIZ, 'src', 'varrer.js'), ...argumentos], { cwd: RAIZ });
  const guardar = (buf) => {
    for (const linha of buf.toString().split('\n')) if (linha.trim()) varredura.log.push(linha);
    if (varredura.log.length > 400) varredura.log.splice(0, varredura.log.length - 400);
  };
  filho.stdout.on('data', guardar);
  filho.stderr.on('data', guardar);
  filho.on('close', (codigo) => {
    Object.assign(varredura, { rodando: false, fim: new Date().toISOString(), codigo });
    filho = null;
    console.log(`Varredura terminou (código ${codigo}).`);
  });
  console.log(`Varredura: ${descricao}`);
}

// ---------- rotas ----------
// Todas as lojas (Carrefour, Sam's e Atacadão) + os locais já carregados (lojas e CEPs).
async function apiLojas() {
  const todas = await lojasDoSite();
  const dados = await lerDados();
  const config = await lerConfig();
  const marcadas = new Set(config.lojas.filter((l) => l.carregar).map((l) => l.id));
  const carregadas = new Map((dados?.locais ?? []).map((l) => [l.id, l]));
  const quando = (id) => carregadas.get(id)?.atualizadoEm ?? dados?.geradoEm ?? null;
  const lojas = todas
    .map((l) => ({
      id: l.id, rede: l.rede ?? 'carrefour', tipo: 'loja', nome: l.nome, chave: l.nome, cidade: l.city, uf: l.state,
      endereco: `${l.street}, ${l.neighborhood}`,
      carregada: carregadas.has(l.id), atualizadoEm: carregadas.has(l.id) ? quando(l.id) : null,
      marcada: marcadas.has(l.id),
    }))
    .sort((a, b) => `${a.uf}${a.cidade}${a.nome}`.localeCompare(`${b.uf}${b.cidade}${b.nome}`, 'pt-BR'));
  // CEPs carregados e lojas que o site não lista mais (só dá para manter ou tirar).
  const outros = (dados?.locais ?? []).filter((l) => !lojas.some((x) => x.id === l.id)).map((l) => {
    const cep = l.tipo === 'cep' || l.id.startsWith('cep-') ? (l.cep || l.id.slice(4)) : null;
    return {
      id: l.id, rede: l.rede ?? 'carrefour', tipo: cep ? 'cep' : 'loja', nome: l.nome, chave: cep ?? l.nome, cidade: l.cidade ?? '', uf: l.uf ?? '',
      endereco: l.endereco ?? '', carregada: true, atualizadoEm: quando(l.id), soManter: !cep,
    };
  });
  // CEPs marcados em config.json que ainda não foram carregados.
  const cepsMarcados = config.ceps.map((c) => String(c).replace(/\D/g, '')).filter((c) => c.length === 8 && !carregadas.has(`cep-${c}`))
    .map((c) => ({ id: `cep-${c}`, rede: 'carrefour', tipo: 'cep', nome: `CEP ${formatarCep(c)}`, chave: c, cidade: '', uf: '', endereco: 'preço de entrega', carregada: false, marcada: true }));
  return { lojas: [...lojas, ...outros, ...cepsMarcados], minPorLoja: MIN_POR_LOJA,
    // Juntar redes pela 1ª vez busca o código de barras de todos os produtos.
    eansGuardados: existsSync(join(DADOS, 'eans.json')), temProgresso: existsSync(PROGRESSO) && !varredura.rodando };
}

async function apiCarregar(corpo) {
  if (varredura.rodando) return [409, { erro: 'Já há uma varredura rodando.' }];
  const { ler = [], manter = [], comparar = true } = corpo;
  const { lojas } = await apiLojas();
  const porId = new Map(lojas.map((l) => [l.id, l]));
  // Um id "cep-XXXXXXXX" que ainda não está carregado é um CEP novo.
  const local = (id) => {
    if (porId.has(id)) return porId.get(id);
    const m = /^cep-(\d{8})$/.exec(id);
    return m ? { id, rede: 'carrefour', tipo: 'cep', chave: m[1], nome: `CEP ${formatarCep(m[1])}` } : null;
  };
  const aLer = ler.map(local).filter((l) => l && !l.soManter);
  const mantidos = manter.map(local).filter(Boolean);
  // Guarda a escolha em config.json (vale para o npm run varrer também).
  const escolhidos = [...mantidos, ...aLer].filter((l) => !l.soManter);
  const config = sincronizar(await lerConfig(), await lojasDoSite(), escolhidos.filter((l) => l.tipo === 'loja').map((l) => l.id));
  config.ceps = escolhidos.filter((l) => l.tipo === 'cep').map((l) => l.chave);
  await gravarConfig(config);
  if (!aLer.length) {
    // Só tirar (ou manter) lojas: refaz o arquivo sem varrer.
    const saida = juntar(await lerDados(), manter);
    await writeFile(ARQUIVO, JSON.stringify(saida));
    await writeFile(join(DADOS, 'ofertas.html'), await gerarPagina(saida));
    return [200, { feito: true }];
  }
  const args = [];
  const lojasLer = aLer.filter((l) => l.tipo === 'loja').map((l) => l.chave);
  const cepsLer = aLer.filter((l) => l.tipo === 'cep').map((l) => l.chave);
  if (lojasLer.length) args.push('--lojas', lojasLer.join(','));
  if (cepsLer.length) args.push('--cep', cepsLer.join(','));
  if (manter.length) args.push('--manter', manter.join(','));
  if (!comparar) args.push('--sem-comparar');
  iniciarVarredura(args, `lendo ${aLer.map((l) => l.nome).join(', ')}`);
  return [202, { iniciado: true }];
}

async function pagina() {
  const dados = (await lerDados()) ?? { geradoEm: new Date().toISOString(), locais: [], total: 0, produtos: [] };
  return gerarPagina(dados);
}

async function lerCorpo(req) {
  let s = '';
  for await (const c of req) s += c;
  return s ? JSON.parse(s) : {};
}

const servidor = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const json = (status, obj) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(obj));
  };
  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(await pagina());
    }
    if (req.method === 'GET' && url.pathname === '/api/lojas') return json(200, await apiLojas());
    if (req.method === 'GET' && url.pathname === '/api/varredura') return json(200, varredura);
    if (req.method === 'POST' && url.pathname === '/api/carregar') return json(...(await apiCarregar(await lerCorpo(req))));
    if (req.method === 'POST' && url.pathname === '/api/continuar') {
      if (varredura.rodando) return json(409, { erro: 'Já há uma varredura rodando.' });
      if (!existsSync(PROGRESSO)) return json(400, { erro: 'Não há varredura interrompida para continuar.' });
      iniciarVarredura(['--continuar'], 'continuando a varredura interrompida');
      return json(202, { iniciado: true });
    }
    if (req.method === 'POST' && url.pathname === '/api/parar') {
      // O progresso é salvo a cada listagem; dá para continuar depois.
      filho?.kill('SIGTERM');
      return json(200, { parando: !!filho });
    }
    json(404, { erro: 'não encontrado' });
  } catch (erro) {
    console.error(erro);
    json(500, { erro: erro.message });
  }
});

servidor.listen(PORTA, '127.0.0.1', () => {
  const endereco = `http://localhost:${PORTA}`;
  console.log(`Tela em ${endereco}  (Ctrl+C para parar)`);
  if (!process.argv.includes('--sem-abrir')) abrirNoNavegador(endereco);
  // Já busca a lista de lojas, para a janela "Lojas…" abrir rápido.
  lojasDoSite().catch((erro) => console.error(`! Lista de lojas: ${erro.message}`));
});
