// Formato de dados/produtos.json com várias lojas:
//
//   { geradoEm, locais: [{ id, rede, nome, tipo, cep, endereco, regiao }],
//     total, produtos: [{ id, rede, eans, sku, nome, marca, departamento, categoria,
//       subcategoria, link, imagem, unidade, precoSemCep,
//       lojas: { [idLocal]: { preco, precoDe?, precoPix?, disponivel,
//                             vendedor, selos?, precoAtacado?, patrocinado? } } }] }
//
// O catálogo fica uma vez só por rede; cada loja guarda só o que muda de uma
// para outra. `rede` é carrefour ou sams (sem rede = carrefour, arquivos
// antigos); os ids do Sam's levam "sams-" na frente. O mesmo produto em duas
// redes fica duas vezes, uma por rede: a tela junta os dois pelo código de
// barras (`eans`). Campos vazios ficam de fora. As promoções e descontos são
// calculados na tela (calcularOfertas, de normalizar.js, vai embutido nela).

const CATALOGO = ['id', 'rede', 'eans', 'sku', 'nome', 'marca', 'departamento', 'categoria', 'subcategoria', 'link', 'imagem', 'unidade'];

/** Só os campos que variam por loja, sem os vazios. */
export function campoDaLoja(r) {
  const l = { preco: r.preco, disponivel: !!r.disponivel, vendedor: r.vendedor ?? '' };
  if (r.precoDe != null && r.precoDe !== r.preco) l.precoDe = r.precoDe;
  if (r.precoPix) l.precoPix = r.precoPix;
  if (r.selos?.length) l.selos = r.selos.map((s) => ({ texto: s.texto }));
  if (r.precoAtacado) l.precoAtacado = r.precoAtacado;
  if (r.patrocinado) l.patrocinado = true;
  return l;
}

/**
 * `locais`: lista de lojas/CEPs; `porLocal[id]`: { idProduto: registro de
 * normalizar() }; `precosSemCep`: { idProduto: preço sem CEP }.
 */
export function montarSaida(locais, porLocal, precosSemCep = {}) {
  const catalogo = new Map();
  for (const local of locais) {
    for (const r of Object.values(porLocal[local.id] ?? {})) {
      let c = catalogo.get(r.id);
      if (!c) {
        c = Object.fromEntries(CATALOGO.map((k) => [k, r[k] ?? '']));
        c.rede ||= 'carrefour';
        c.eans = Array.isArray(r.eans) ? r.eans : [];
        c.precoSemCep = precosSemCep[r.id] ?? null;
        c.lojas = {};
        catalogo.set(r.id, c);
      }
      c.lojas[local.id] = campoDaLoja(r);
    }
  }
  const produtos = [...catalogo.values()];
  return { geradoEm: new Date().toISOString(), locais, total: produtos.length, produtos };
}

/** Arquivo antigo (um CEP, produtos "achatados") → formato novo. */
export function converterAntigo(dados) {
  if (dados.locais) return dados;
  const cep = dados.regiao?.cep ?? '';
  const local = {
    id: `cep-${cep.replace(/\D/g, '')}`,
    rede: 'carrefour',
    nome: `CEP ${cep}`,
    tipo: 'cep',
    cep,
    endereco: dados.regiao?.endereco ?? '',
    regiao: dados.regiao?.regiao ?? '',
  };
  const porLocal = { [local.id]: Object.fromEntries(dados.produtos.map((p) => [p.id, p])) };
  const semCep = Object.fromEntries(dados.produtos.filter((p) => p.precoSemCep != null).map((p) => [p.id, p.precoSemCep]));
  return { ...montarSaida([local], porLocal, semCep), geradoEm: dados.geradoEm };
}

const simples = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const titulo = (s) => String(s ?? '').toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase());

/**
 * Dá a cada loja de retirada um `nome` único e um `id` estável. O site
 * repete nomes, às vezes na mesma cidade (dois "Hiper Osasco"): aí o bairro
 * entra no nome ("Hiper Osasco - Vila Yara"); se ainda repetir, o CEP.
 */
export function nomearLojas(lojas) {
  const contar = (f) => {
    const m = new Map();
    for (const l of lojas) m.set(f(l), (m.get(f(l)) ?? 0) + 1);
    return m;
  };
  const porNome = contar((l) => simples(l.name));
  const porBairro = contar((l) => simples(`${l.name} ${l.neighborhood}`));
  return lojas.map((l) => {
    let nome = l.name.trim();
    if (porNome.get(simples(l.name)) > 1) nome = `${nome} - ${titulo(l.neighborhood)}`;
    if (porBairro.get(simples(`${l.name} ${l.neighborhood}`)) > 1) nome = `${l.name.trim()} - ${l.postal_code}`;
    return { ...l, nome, id: simples(nome).replace(/ /g, '-') };
  });
}

/** Registros "achatados" (catálogo + campos da loja) de um local já salvo. */
export function registrosDoLocal(dados, id) {
  const saida = {};
  for (const p of dados.produtos) {
    const l = p.lojas[id];
    if (!l) continue;
    const { lojas, precoSemCep, ...catalogo } = p;
    saida[p.id] = { ...catalogo, ...l };
  }
  return saida;
}

/**
 * Junta locais já salvos (`manter`, ids de `anteriores`) com os que acabaram
 * de ser lidos. Preço sem CEP: o novo vale; o antigo fica para quem não foi relido.
 */
export function juntar(anteriores, manter, novosLocais = [], novosPorLocal = {}, novosSemCep = {}) {
  const novosIds = new Set(novosLocais.map((l) => l.id));
  const mantidos = (anteriores?.locais ?? []).filter((l) => manter.includes(l.id) && !novosIds.has(l.id));
  const porLocal = { ...novosPorLocal };
  for (const l of mantidos) porLocal[l.id] = registrosDoLocal(anteriores, l.id);
  const semCep = {};
  for (const p of anteriores?.produtos ?? []) if (p.precoSemCep != null) semCep[p.id] = p.precoSemCep;
  Object.assign(semCep, novosSemCep);
  const locais = [...mantidos, ...novosLocais].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
  return montarSaida(locais, porLocal, semCep);
}
