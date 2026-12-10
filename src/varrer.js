#!/usr/bin/env node
// Varre o catálogo inteiro do Mercado Carrefour, do Sam's Club e do Atacadão em
// uma ou mais lojas (ou CEPs) e gera dados/produtos.json e dados/ofertas.html (a tela, já
// com os dados).
//
//   npm start                                       → escolher as lojas pela tela (o mais fácil)
//   npm run varrer                                  → as lojas de config.json (a última escolha)
//   npm run varrer -- --lojas "Hiper Partenon,Sam's Porto Alegre,Atacadão Sertório"
//   npm run varrer -- --cep 01310100,90670001       → CEPs de entrega
//   npm run varrer -- --listar-lojas "campinas"     → lojas de retirada (nome, cidade, UF ou bairro)
//   npm run varrer -- --continuar                   → retoma uma varredura interrompida
//   npm run varrer -- --pausa 2000                  → mais devagar (ms entre requisições)
//   npm run varrer -- --sem-comparar                → não busca o preço sem CEP
//   npm run varrer -- --lojas X --manter id1,id2    → lê X e mantém id1, id2 do arquivo atual
//                                                     (é o que a tela faz em npm start)
//
// Cada loja é lida numa sessão própria, escolhida como no "retire na loja"
// do site; cada uma tem seus preços. No fim, uma passada SEM CEP: alguns
// produtos custam bem menos numa loja sem que o site marque desconto
// (ex.: R$ 1,95 no Hiper Partenon, R$ 4,99 sem CEP). Uma passada por rede, menos
// no Atacadão, que sem loja não mostra o catálogo.
//
// Com mais de uma rede no mesmo arquivo, busca no fim o código de barras
// dos produtos (guardado em dados/eans.json): é por ele que a tela acha o
// mesmo produto em outra rede.

import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REDES, VerificacaoHumana, formatarCep, idDoProduto } from './carrefour.js';
import { clienteDaRede } from './atacadao.js';
import { calcularOfertas, juntarEans, mesmaEmbalagem, normalizar, precoDoProduto } from './normalizar.js';
import { todasAsLojas } from './lojas.js';
import { converterAntigo, juntar } from './formato.js';
import { gerarPagina } from './gerar-pagina.js';
import { gravarConfig, lerConfig, lojasMarcadas, sincronizar } from './config.js';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const DADOS = join(RAIZ, 'dados');
const PROGRESSO = join(DADOS, 'progresso.json');
const CACHE_EANS = join(DADOS, 'eans.json');
const POR_PAGINA = 100;
const TETO_PAGINAS = 50; // o site não passa da página 50 numa listagem

const lista = (v) => (v ? String(v).split(',').map((x) => x.trim()).filter(Boolean) : []);
const simples = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

async function argumentos() {
  const a = process.argv.slice(2);
  const tem = (nome) => a.includes(`--${nome}`);
  const valor = (nome, padrao) => {
    const i = a.indexOf(`--${nome}`);
    return i >= 0 && a[i + 1] && !a[i + 1].startsWith('--') ? a[i + 1] : padrao;
  };
  let lojas = lista(valor('lojas'));
  let ceps = lista(valor('cep'));
  if (!lojas.length && !ceps.length) {
    // As lojas com "carregar": true em config.json, e os CEPs de lá.
    const config = await lerConfig();
    lojas = lojasMarcadas(config);
    ceps = config.ceps;
  }
  return {
    lojas,
    ceps,
    listarLojas: tem('listar-lojas') ? valor('listar-lojas', '') : null,
    pausaMs: Number(valor('pausa', 1200)),
    continuar: tem('continuar'),
    soDepartamento: valor('departamento', null), // ex.: bebidas (para testar)
    comparar: !tem('sem-comparar'),
    manter: lista(valor('manter')),
  };
}

const descreverLoja = (l) => `${l.nome} — ${l.street}, ${l.neighborhood}, ${l.city}/${l.state}`;

/** Nomes de loja e CEPs → lista de locais a varrer. */
async function resolverLocais(args) {
  const locais = [];
  if (args.lojas.length) {
    const todas = await todasAsLojas();
    await gravarConfig(sincronizar(await lerConfig(), todas)); // lista de lojas em dia
    for (const nome of args.lojas) {
      const alvo = simples(nome);
      // O nome único da loja ("Hiper Osasco - Vila Yara"), o id, ou um pedaço
      // que só bata com uma loja.
      let achadas = todas.filter((l) => simples(l.nome) === alvo || l.id === nome);
      if (!achadas.length) achadas = todas.filter((l) => simples(l.name) === alvo);
      if (!achadas.length) achadas = todas.filter((l) => simples(`${l.nome} ${l.city} ${l.state}`).includes(alvo));
      if (achadas.length !== 1) {
        const dica = achadas.length ? achadas.map((l) => `\n    ${descreverLoja(l)}`).join('') : '';
        throw new Error(
          achadas.length
            ? `"${nome}" bate com mais de uma loja; use o nome como aparece abaixo:${dica}`
            : `Loja "${nome}" não encontrada. Veja os nomes com: npm run varrer -- --listar-lojas "sua cidade"`,
        );
      }
      const l = achadas[0];
      locais.push({
        id: l.id, rede: l.rede ?? 'carrefour', nome: l.nome, tipo: 'loja', cidade: l.city, uf: l.state, cep: l.postal_code, loja: l,
      });
    }
  }
  for (const c of args.ceps) {
    const cep = formatarCep(c);
    locais.push({ id: `cep-${cep.replace(/\D/g, '')}`, rede: 'carrefour', nome: `CEP ${cep}`, tipo: 'cep', cep });
  }
  return locais;
}

const profundidade = (c) => c.split('/').length - 2; // /categoria/x = 1

/**
 * Códigos de barras dos produtos de `saida`, quando ela tem mais de uma rede.
 * Os já buscados ficam em dados/eans.json (não mudam); faltando, busca 50 por
 * requisição. Junta com os que vieram no endereço do produto.
 */
async function completarEans(saida, { pausaMs, clientes }) {
  const redes = [...new Set(saida.locais.map((l) => l.rede ?? 'carrefour'))];
  if (redes.length < 2) return;
  const cache = existsSync(CACHE_EANS) ? JSON.parse(await readFile(CACHE_EANS, 'utf8')) : {};
  for (const rede of redes) {
    const faltam = saida.produtos.filter((p) => (p.rede ?? 'carrefour') === rede && !cache[p.id]);
    if (!faltam.length) continue;
    console.log(`\n=== Códigos de barras: ${REDES[rede].nome}, ${faltam.length} produtos (só da primeira vez) ===`);
    const cf = clienteDaRede({ rede, pausaMs });
    clientes.push(cf);
    const nativo = (id) => (rede === 'carrefour' ? id : id.slice(rede.length + 1));
    for (let i = 0; i < faltam.length; i += 500) {
      const lote = faltam.slice(i, i + 500);
      const achados = await cf.codigosDeBarras(lote.map((p) => nativo(p.id)));
      for (const p of lote) cache[p.id] = achados[nativo(p.id)] ?? [];
      await writeFile(CACHE_EANS, JSON.stringify(cache));
      console.log(`  ✔ ${Math.min(i + 500, faltam.length)} de ${faltam.length}`);
    }
  }
  for (const p of saida.produtos) if (cache[p.id]) p.eans = juntarEans(p.eans ?? [], cache[p.id]);
}

/** Quantos produtos estão em mais de uma rede (mesmo código e embalagem), mais ou menos como a tela junta. */
function emMaisDeUmaRede(produtos) {
  const preco = (x) => Math.min(...Object.values(x.lojas).map((l) => l.preco || Infinity));
  const porEan = new Map();
  const achados = [];
  const redeDoProduto = (p) => p.rede ?? 'carrefour';
  const ordem = [...produtos].sort((a, b) => (redeDoProduto(a) === 'carrefour' ? 0 : 1) - (redeDoProduto(b) === 'carrefour' ? 0 : 1));
  for (const p of ordem) {
    const rede = redeDoProduto(p);
    const igual = (p.eans ?? []).map((e) => porEan.get(e))
      .find((o) => o && !o.redes.has(rede) && mesmaEmbalagem(o.p.nome, preco(o.p), p.nome, preco(p)));
    if (igual) {
      igual.redes.add(rede);
      continue;
    }
    const grupo = { p, redes: new Set([rede]) };
    achados.push(grupo);
    for (const e of p.eans ?? []) if (!porEan.has(e)) porEan.set(e, grupo);
  }
  return achados.filter((g) => g.redes.size > 1).length;
}

/**
 * Percorre as listagens a partir de `departamentos`, descendo para as
 * subcategorias quando uma listagem passa do teto de páginas. `guardar`
 * recebe os produtos crus de cada página e devolve quantos eram novos.
 */
async function percorrer({ cf, departamentos, filhos, feitas, guardar, salvar, total, lacunas }) {
  const fila = departamentos.filter((d) => !feitas.has(d));
  while (fila.length) {
    const caminho = fila.shift();
    const primeira = await cf.listagem(caminho, { pagina: 1, porPagina: POR_PAGINA });
    if (!primeira.valida || primeira.total === 0) {
      console.log(`· ${caminho}: vazio nesta região`);
      feitas.add(caminho);
      continue;
    }

    const sub = filhos.get(caminho) ?? [];
    const cabe = primeira.total <= POR_PAGINA * TETO_PAGINAS;
    let novos = guardar(primeira.produtos, caminho);

    if (!cabe && sub.length) {
      // Grande demais para uma listagem só: desce para as subcategorias.
      console.log(`▸ ${caminho}: ${primeira.total} produtos — dividindo em ${sub.length} subcategorias`);
      fila.unshift(...sub.filter((s) => !feitas.has(s)));
      lacunas?.push({ caminho, total: primeira.total });
    } else {
      const paginas = Math.min(Math.ceil(primeira.total / POR_PAGINA), TETO_PAGINAS);
      for (let p = 2; p <= paginas; p++) {
        const pg = await cf.listagem(caminho, { pagina: p, porPagina: POR_PAGINA });
        novos += guardar(pg.produtos, caminho);
        if (pg.produtos.length === 0) break;
      }
      if (!cabe) console.log(`  ! ${caminho} tem ${primeira.total} produtos e não tem subcategorias: só os primeiros ${POR_PAGINA * TETO_PAGINAS} são alcançáveis`);
      console.log(`✔ ${caminho}: ${primeira.total} produtos (${novos} novos) — total acumulado ${total()}`);
    }
    feitas.add(caminho);
    await salvar();
  }
}

async function main() {
  const args = await argumentos();
  await mkdir(DADOS, { recursive: true });
  const clientes = [];
  const inicio = Date.now();

  if (args.listarLojas != null) {
    const alvo = simples(args.listarLojas);
    const todas = await todasAsLojas();
    await gravarConfig(sincronizar(await lerConfig(), todas));
    const lojas = todas.filter((l) => simples(`${l.nome} ${l.city} ${l.state} ${l.neighborhood}`).includes(alvo));
    for (const l of lojas.sort((a, b) => `${a.state}${a.city}${a.nome}`.localeCompare(`${b.state}${b.city}${b.nome}`, 'pt-BR'))) {
      console.log(descreverLoja(l));
    }
    console.log(`\n${lojas.length} lojas. Use o nome em --lojas, ou marque "carregar": true em config.json (lista atualizada).`);
    return;
  }

  let estado = null;
  if (args.continuar && existsSync(PROGRESSO)) {
    const salvo = JSON.parse(await readFile(PROGRESSO, 'utf8'));
    if (salvo.locais) {
      estado = salvo;
      console.log(`Retomando: ${estado.locais.map((l) => l.nome).join(', ')}.`);
    } else {
      console.log('O progresso salvo é de uma versão antiga; começando do zero.');
    }
  }

  if (!estado) {
    if (!args.lojas.length && !args.ceps.length) {
      console.error(
        'Nenhuma loja escolhida. O mais fácil é escolher pela tela: npm start\n' +
          'Ou marque "carregar": true nas lojas de config.json, ou pelo terminal:\n' +
          '  npm run varrer -- --listar-lojas "sua cidade"\n' +
          '  npm run varrer -- --lojas "Nome da loja"\n' +
          '  npm run varrer -- --cep 01310100          (preço de entrega num CEP)',
      );
      process.exit(1);
    }
    let locais;
    try {
      locais = await resolverLocais(args);
    } catch (erro) {
      console.error(`✖ ${erro.message}`);
      process.exit(1);
    }
    estado = {
      iniciadoEm: new Date().toISOString(), locais, manter: args.manter,
      porLocal: {}, semCepPorRede: {}, lacunas: [],
    };
  }
  // Progresso de versões anteriores: tudo do Carrefour.
  if (estado.semCep && !estado.semCepPorRede) estado.semCepPorRede = { carrefour: estado.semCep };
  delete estado.semCep;
  for (const l of estado.locais) {
    l.rede ??= 'carrefour';
    estado.porLocal[l.id] ??= { feitas: [], produtos: {}, completo: false };
    estado.semCepPorRede[l.rede] ??= { feitas: [], precos: {} };
  }
  console.log(`Lendo: ${estado.locais.map((l) => l.nome).join(' · ')}`);
  if (estado.manter?.length) console.log(`Mantendo do arquivo atual: ${estado.manter.join(', ')}`);

  // Árvore de categorias de cada rede, lida quando a primeira loja dela começa.
  const arvores = {};
  async function arvore(rede) {
    if (arvores[rede]) return arvores[rede];
    console.log(`Lendo a árvore de categorias (${REDES[rede].nome})...`);
    const cf = clienteDaRede({ rede, pausaMs: args.pausaMs });
    clientes.push(cf);
    let caminhos = await cf.categorias();
    if (args.soDepartamento) caminhos = caminhos.filter((c) => c.startsWith(`/categoria/${args.soDepartamento}`));
    const filhos = new Map();
    for (const c of caminhos) {
      if (profundidade(c) < 2) continue;
      const pai = c.slice(0, c.lastIndexOf('/'));
      if (!filhos.has(pai)) filhos.set(pai, []);
      filhos.get(pai).push(c);
    }
    const departamentos = caminhos.filter((c) => profundidade(c) === 1);
    console.log(`  ✔ ${departamentos.length} departamentos, ${caminhos.length} categorias no total`);
    return (arvores[rede] = { departamentos, filhos });
  }

  // `feitas` fica como Set durante a varredura e vira lista ao salvar.
  const feitas = {};
  for (const l of estado.locais) feitas[l.id] = new Set(estado.porLocal[l.id].feitas);
  const feitasSemCep = Object.fromEntries(Object.entries(estado.semCepPorRede).map(([r, x]) => [r, new Set(x.feitas)]));
  const salvarProgresso = () => {
    const porLocal = Object.fromEntries(
      Object.entries(estado.porLocal).map(([id, x]) => [id, { ...x, feitas: [...(feitas[id] ?? [])] }]),
    );
    const semCepPorRede = Object.fromEntries(
      Object.entries(estado.semCepPorRede).map(([r, x]) => [r, { ...x, feitas: [...(feitasSemCep[r] ?? [])] }]),
    );
    return writeFile(PROGRESSO, JSON.stringify({ ...estado, porLocal, semCepPorRede }));
  };

  try {
    for (const local of [...estado.locais]) {
      const dados = estado.porLocal[local.id];
      if (dados.completo) continue;
      console.log(`\n=== ${local.nome} ===`);
      const rede = REDES[local.rede];
      const { departamentos, filhos } = await arvore(rede.id);
      const cf = clienteDaRede({ rede: rede.id, pausaMs: args.pausaMs });
      clientes.push(cf);
      const r = local.tipo === 'loja' ? await cf.definirLoja(local.loja) : await cf.definirCep(local.cep);
      Object.assign(local, { regiao: r.regiao, endereco: r.endereco || local.endereco || '' });
      console.log(`  ✔ ${local.endereco || r.cep}`);
      const igual = estado.locais.find((o) => o !== local && o.regiao === local.regiao);
      if (igual) {
        // Mesma região = mesmos preços: não vale ler de novo.
        console.log(`  = mesma região de ${igual.nome}; pulando`);
        estado.locais = estado.locais.filter((o) => o !== local);
        delete estado.porLocal[local.id];
        continue;
      }
      const guardar = (lista, origem) => {
        let novos = 0;
        for (const p of lista) {
          const n = normalizar(p, origem, rede);
          if (!n) continue;
          if (!dados.produtos[n.id]) novos++;
          dados.produtos[n.id] ??= n;
        }
        return novos;
      };
      await percorrer({
        cf, departamentos, filhos, feitas: feitas[local.id], guardar, salvar: salvarProgresso, lacunas: estado.lacunas,
        total: () => Object.keys(dados.produtos).length,
      });
      dados.completo = true;
      local.atualizadoEm = new Date().toISOString();
      await salvarProgresso();
    }

    // Preço sem CEP (sem loja), uma passada por rede.
    for (const rede of args.comparar ? Object.keys(estado.semCepPorRede) : []) {
      const semCepRede = estado.semCepPorRede[rede];
      const locaisRede = estado.locais.filter((l) => l.rede === rede);
      if (!locaisRede.length || REDES[rede].semPrecoSemCep) continue;
      const { departamentos, filhos } = await arvore(rede);
      const todos = locaisRede.flatMap((l) => Object.values(estado.porLocal[l.id].produtos));
      const existe = new Set(todos.map((p) => p.id));
      // Só os departamentos que tiveram produto em alguma loja.
      const usados = new Set(todos.map((p) => (p.origem ?? '').split('/').slice(0, 3).join('/')));
      const deptosSemCep = departamentos.filter((d) => usados.has(d));
      console.log(`\n=== ${REDES[rede].nome} sem CEP (comparação, ${deptosSemCep.length} departamentos) ===`);
      const semCep = clienteDaRede({ rede, pausaMs: args.pausaMs });
      clientes.push(semCep);
      await semCep.requisitar('/'); // sessão nova, sem região
      const guardarSemCep = (lista) => {
        let novos = 0;
        for (const p of lista) {
          const preco = precoDoProduto(p);
          const id = idDoProduto(rede, p.productId);
          if (!preco || !existe.has(id) || semCepRede.precos[id]) continue;
          semCepRede.precos[id] = preco;
          novos++;
        }
        return novos;
      };
      feitasSemCep[rede] ??= new Set();
      await percorrer({
        cf: semCep, departamentos: deptosSemCep, filhos, feitas: feitasSemCep[rede], guardar: guardarSemCep,
        salvar: salvarProgresso, total: () => `${Object.keys(semCepRede.precos).length} com preço sem CEP`,
      });
    }
  } catch (erro) {
    await salvarProgresso();
    if (erro instanceof VerificacaoHumana) {
      console.error(`\n✖ ${erro.message}`);
      process.exit(2);
    }
    console.error(`\n✖ Parou com erro: ${erro.message}\n  O progresso foi salvo. Rode de novo com --continuar.`);
    process.exit(1);
  }

  const locais = estado.locais.map(({ loja, ...l }) => l);
  const produtosPorLocal = Object.fromEntries(locais.map((l) => [l.id, estado.porLocal[l.id].produtos]));
  const ARQUIVO = join(DADOS, 'produtos.json');
  const anteriores = estado.manter?.length && existsSync(ARQUIVO)
    ? converterAntigo(JSON.parse(await readFile(ARQUIVO, 'utf8')))
    : null;
  const precosSemCep = args.comparar ? Object.assign({}, ...Object.values(estado.semCepPorRede).map((x) => x.precos)) : {};
  const saida = juntar(anteriores, estado.manter ?? [], locais, produtosPorLocal, precosSemCep);
  try {
    await completarEans(saida, { pausaMs: args.pausaMs, clientes });
  } catch (erro) {
    // Sem os códigos, cada rede aparece separada; a próxima varredura completa.
    console.error(`\n! Não deu para buscar os códigos de barras (${erro.message}).\n  Os produtos de cada rede ficam separados na tela; a próxima varredura continua de onde parou.`);
  }
  await writeFile(ARQUIVO, JSON.stringify(saida));
  await writeFile(join(DADOS, 'ofertas.html'), await gerarPagina(saida));
  await unlink(PROGRESSO).catch(() => {});

  const min = ((Date.now() - inicio) / 60000).toFixed(1);
  const requisicoes = clientes.reduce((s, c) => s + c.requisicoes, 0);
  console.log(`\nPronto em ${min} min, ${requisicoes} requisições. ${saida.total} produtos diferentes.`);
  for (const l of saida.locais) {
    const ps = saida.produtos.filter((p) => p.lojas[l.id]).map((p) => calcularOfertas({ ...p.lojas[l.id], precoSemCep: p.precoSemCep }));
    const desc = ps.filter((p) => p.descontoPct > 0).length;
    const promo = ps.filter((p) => p.promo?.fator).length;
    const reg = ps.filter((p) => p.descontoRegionalPct > 0).length;
    console.log(`  ${l.nome}: ${ps.length} produtos · ${desc} com desconto · ${promo} com leve-mais · ${reg} abaixo do preço sem CEP`);
  }
  if (saida.locais.length > 1) {
    const unico = saida.produtos.filter((p) => {
      const precos = Object.values(p.lojas).map((x) => x.preco).filter(Boolean).sort((a, b) => a - b);
      return precos.length > 1 && precos[0] < precos[1];
    }).length;
    console.log(`  ${unico} produtos têm uma loja mais barata que todas as outras`);
  }
  if (new Set(saida.locais.map((l) => l.rede ?? 'carrefour')).size > 1) {
    console.log(`  ${emMaisDeUmaRede(saida.produtos)} produtos estão em mais de uma rede (mesmo código de barras)`);
  }
  console.log(`  Abra: ${join(DADOS, 'ofertas.html')}  (ou: npm run abrir)`);
}

main().catch((erro) => {
  console.error(`✖ ${erro.message}`);
  process.exit(1);
});
