#!/usr/bin/env node
// Servidor local da tela: npm start → http://localhost:3210
//
// Serve a tela com os dados atuais e deixa escolher as lojas pela própria
// tela (botão "Lojas"): lista as lojas de retirada das UFs de config.json,
// e "Carregar" roda src/varrer.js com as lojas novas, mantendo as que já
// estavam carregadas. Uma varredura por vez. Só escuta em 127.0.0.1.

import http from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Carrefour } from './carrefour.js';
import { converterAntigo, idDaLoja, juntar } from './formato.js';
import { gerarPagina } from './gerar-pagina.js';
import { abrirNoNavegador } from './navegador.js';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const DADOS = join(RAIZ, 'dados');
const ARQUIVO = join(DADOS, 'produtos.json');
const CONFIG = join(RAIZ, 'config.json');
const PROGRESSO = join(DADOS, 'progresso.json');
const PORTA = Number(process.env.PORTA || 3210);
const MIN_POR_LOJA = 7; // estimativa mostrada na tela

const lerJson = async (f, padrao) => (existsSync(f) ? JSON.parse(await readFile(f, 'utf8')) : padrao);
const lerDados = async () => (existsSync(ARQUIVO) ? converterAntigo(await lerJson(ARQUIVO)) : null);
const lerConfig = () => lerJson(CONFIG, {});

// ---------- lojas do site (guardadas por 6 h) ----------
let cacheLojas = null;
async function lojasDoSite() {
  if (cacheLojas && Date.now() - cacheLojas.em < 6 * 3600_000) return cacheLojas.lojas;
  const lojas = await new Carrefour({ pausaMs: 500 }).lojasDeRetirada();
  cacheLojas = { em: Date.now(), lojas };
  return lojas;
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
async function apiLojas(url) {
  const config = await lerConfig();
  const ufs = (url.searchParams.get('uf') || (config.ufs ?? ['RS', 'SC']).join(','))
    .split(',').map((x) => x.trim().toUpperCase()).filter(Boolean);
  const todas = await lojasDoSite();
  const dados = await lerDados();
  const carregadas = new Map((dados?.locais ?? []).map((l) => [l.id, l]));
  const lojas = todas
    .filter((l) => ufs.includes(l.state))
    .map((l) => {
      const id = idDaLoja(l, todas);
      const c = carregadas.get(id);
      return {
        id, nome: l.name, cidade: l.city, uf: l.state, endereco: `${l.street}, ${l.neighborhood}`,
        chave: todas.filter((o) => o.name === l.name).length > 1 ? `${l.name} (${l.city})` : l.name,
        carregada: !!c, atualizadoEm: c?.atualizadoEm ?? dados?.geradoEm ?? null,
      };
    })
    .sort((a, b) => `${a.uf}${a.cidade}${a.nome}`.localeCompare(`${b.uf}${b.cidade}${b.nome}`, 'pt-BR'));
  // Locais carregados que não são lojas dessas UFs (CEPs, outras UFs) também aparecem.
  const outros = (dados?.locais ?? []).filter((l) => !lojas.some((x) => x.id === l.id))
    .map((l) => ({ id: l.id, nome: l.nome, cidade: l.cidade ?? '', uf: l.uf ?? '', endereco: l.endereco ?? '', carregada: true, atualizadoEm: l.atualizadoEm ?? dados.geradoEm, soManter: true }));
  return { ufs, lojas: [...lojas, ...outros], minPorLoja: MIN_POR_LOJA, temProgresso: existsSync(PROGRESSO) && !varredura.rodando };
}

async function apiCarregar(corpo) {
  if (varredura.rodando) return [409, { erro: 'Já há uma varredura rodando.' }];
  const { ler = [], manter = [], comparar = true } = corpo;
  const { lojas } = await apiLojas(new URL('http://x/'));
  const porId = new Map(lojas.map((l) => [l.id, l]));
  const aLer = ler.map((id) => porId.get(id)).filter((l) => l && !l.soManter);
  // Guarda a escolha em config.json (vale para o npm run varrer também).
  const config = await lerConfig();
  const nomes = [...manter.map((id) => porId.get(id)).filter((l) => l && !l.soManter), ...aLer].map((l) => l.chave);
  await writeFile(CONFIG, JSON.stringify({ ...config, lojas: nomes, ceps: config.ceps ?? [] }, null, 2) + '\n');
  if (!aLer.length) {
    // Só tirar (ou manter) lojas: refaz o arquivo sem varrer.
    const saida = juntar(await lerDados(), manter);
    await writeFile(ARQUIVO, JSON.stringify(saida));
    await writeFile(join(DADOS, 'ofertas.html'), await gerarPagina(saida));
    return [200, { feito: true }];
  }
  const args = ['--lojas', aLer.map((l) => l.chave).join(',')];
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
    if (req.method === 'GET' && url.pathname === '/api/lojas') return json(200, await apiLojas(url));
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
});
