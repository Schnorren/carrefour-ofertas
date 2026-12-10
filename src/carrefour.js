// Cliente do mercado.carrefour.com.br e do samsclub.com.br (o Sam's Club é do
// Grupo Carrefour e usa o mesmo site por baixo: mesmas listagens, mesmo
// formulário de loja).
//
// Lê só o que o site entrega para qualquer visitante: as páginas públicas de
// categoria (no formato `.data`, o mesmo que o próprio site busca ao navegar)
// e o formulário de CEP/loja. Vai devagar, uma requisição por vez, e PARA se o
// site pedir verificação de humano — não tenta contornar.

import { decodificarResposta } from './turbo-stream.js';
import { nomearLojas } from './formato.js';

export const REDES = {
  carrefour: {
    id: 'carrefour',
    nome: 'Carrefour',
    base: 'https://mercado.carrefour.com.br',
    vtex: 'carrefourbrfood', // conta da plataforma (VTEX), para o código de barras
  },
  sams: {
    id: 'sams',
    nome: "Sam's Club",
    base: 'https://www.samsclub.com.br',
    vtex: 'samsclub',
    // O sitemap lista as categorias sem o /categoria/ do endereço.
    prefixoCategoria: '/categoria',
    ignorar: ['/categoria/membership'], // a própria assinatura do clube
    // O site só acha clubes perto de um CEP: estes cobrem todos os que ele tem.
    cepsDasLojas: [
      '01310100', '13010000', '13201000', '14010000', '18010000', '12210000', '11010000', '17010000',
      '19010000', '20040000', '30130000', '80010000', '88010000', '89201000', '89010000', '90010000',
      '95020000', '74003010', '79002000', '40010000', '49010000', '57020000', '50010000', '58010000',
      '59010000', '60010000', '70040000', '38400000', '86010000', '66010000', '69005000',
    ],
  },
  // Outra plataforma: o cliente próprio está em atacadao.js.
  atacadao: {
    id: 'atacadao',
    nome: 'Atacadão',
    base: 'https://www.atacadao.com.br',
    vtex: 'atacadaobr',
    // Sem loja escolhida o site mostra quase nada: não há preço sem CEP.
    semPrecoSemCep: true,
  },
};

/** Rede de uma loja ou produto salvo (os antigos, sem `rede`, são do Carrefour). */
export const redeDe = (x) => REDES[x?.rede ?? 'carrefour'] ?? REDES.carrefour;

/** Id do produto no arquivo: o do Carrefour fica como o site dá; os outros levam a rede na frente. */
export const idDoProduto = (rede, productId) => (rede === 'carrefour' ? String(productId) : `${rede}-${productId}`);

const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

export class VerificacaoHumana extends Error {
  constructor(url) {
    super(
      `O site pediu verificação de humano (Cloudflare) em ${url}. ` +
        'A varredura parou aqui para não insistir. Espere alguns minutos e rode de novo com --continuar.',
    );
    this.name = 'VerificacaoHumana';
  }
}

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

export function formatarCep(cep) {
  const limpo = String(cep).replace(/\D/g, '');
  if (limpo.length !== 8) throw new Error(`CEP inválido: ${cep}`);
  return `${limpo.slice(0, 5)}-${limpo.slice(5)}`;
}

export class Carrefour {
  constructor({ rede = 'carrefour', pausaMs = 1200, log = console.log } = {}) {
    this.rede = REDES[rede];
    if (!this.rede) throw new Error(`Rede desconhecida: ${rede}`);
    this.base = this.rede.base;
    this.cookies = new Map();
    this.pausaMs = pausaMs;
    this.log = log;
    this.ultima = 0;
    this.requisicoes = 0;
  }

  cabecalhoCookie() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  guardarCookies(resp) {
    for (const linha of resp.headers.getSetCookie?.() ?? []) {
      const [par] = linha.split(';');
      const i = par.indexOf('=');
      if (i > 0) this.cookies.set(par.slice(0, i).trim(), par.slice(i + 1).trim());
    }
  }

  async esperarVez() {
    const jitter = Math.random() * this.pausaMs * 0.5;
    const falta = this.ultima + this.pausaMs + jitter - Date.now();
    if (falta > 0) await dormir(falta);
    this.ultima = Date.now();
  }

  async requisitar(caminho, opcoes = {}, tentativa = 1) {
    await this.esperarVez();
    const url = caminho.startsWith('http') ? caminho : this.base + caminho;
    let resp;
    try {
      resp = await fetch(url, {
        ...opcoes,
        redirect: 'manual',
        headers: {
          'User-Agent': UA,
          'Accept-Language': 'pt-BR,pt;q=0.9',
          Cookie: this.cabecalhoCookie(),
          ...(opcoes.headers ?? {}),
        },
        signal: AbortSignal.timeout(45_000),
      });
    } catch (erro) {
      if (tentativa >= 4) throw erro;
      this.log(`  ! falha de rede (${erro.message}); tentando de novo em ${tentativa * 10}s`);
      await dormir(tentativa * 10_000);
      return this.requisitar(caminho, opcoes, tentativa + 1);
    }
    this.requisicoes++;
    this.guardarCookies(resp);

    const texto = await resp.text();
    const desafio =
      resp.headers.get('cf-mitigated') === 'challenge' ||
      (resp.status === 403 && /challenge-platform|Verificando se você é humano|Just a moment/i.test(texto));
    if (desafio) throw new VerificacaoHumana(url);

    if ([429, 500, 502, 503, 504].includes(resp.status)) {
      if (tentativa >= 4) throw new Error(`HTTP ${resp.status} em ${url} (desisti após ${tentativa} tentativas)`);
      const espera = 15_000 * tentativa;
      this.log(`  ! HTTP ${resp.status}; esperando ${espera / 1000}s e tentando de novo`);
      await dormir(espera);
      return this.requisitar(caminho, opcoes, tentativa + 1);
    }
    if (!resp.ok) throw new Error(`HTTP ${resp.status} em ${url}`);
    return texto;
  }

  async postar(acao, campos) {
    const corpo = new FormData();
    for (const [k, v] of Object.entries(campos)) corpo.set(k, v);
    const texto = await this.requisitar(`/action/${acao}.data`, {
      method: 'POST',
      body: corpo,
      headers: { Origin: this.base, Referer: this.base + '/' },
    });
    return decodificarResposta(texto);
  }

  /** Define o CEP de entrega, do jeito que o formulário do site faz. Devolve a região. */
  async definirCep(cep) {
    const formatado = formatarCep(cep);
    await this.requisitar('/'); // primeira visita, recebe os cookies de sessão
    const dados = await this.postar('set-regionalization', {
      'page-view-id': crypto.randomUUID(),
      source: 'cep-component',
      CEP: formatado,
    });
    const r = dados?.data?.result;
    if (!r?.regionId) throw new Error(`O site não aceitou o CEP ${formatado}`);
    return {
      cep: r.postalCode ?? formatado,
      regiao: r.regionId,
      endereco: r.regionContextProps?.deliveryAddress ?? '',
    };
  }

  /** Lojas de retirada ("retire na loja") do Brasil todo, como o site lista no seletor. */
  async lojasDeRetirada() {
    if (this.rede.id === 'sams') return this.clubesSams();
    await this.requisitar('/');
    const dados = await this.postar('stores-from-pickups', {});
    const lojas = dados?.result?.stores ?? dados?.data?.result?.stores;
    if (!Array.isArray(lojas)) throw new Error('O site não devolveu a lista de lojas de retirada');
    return nomearLojas(lojas); // cada uma ganha `nome` único e `id`
  }

  /**
   * Clubes do Sam's. O site só devolve os clubes perto do CEP digitado, e só
   * na primeira busca de cada sessão: uma sessão nova por CEP da lista.
   */
  async clubesSams() {
    const achados = new Map();
    for (const cep of this.rede.cepsDasLojas) {
      this.cookies = new Map();
      await this.requisitar('/');
      const dados = await this.postar('sams-stores-from-pickups', { postalCode: cep });
      for (const { pickupPoint: p } of dados?.data?.result?.stores ?? []) {
        if (!p?.address || p.isActive === false) continue;
        const a = p.address;
        achados.set(`${p.friendlyName}|${a.postalCode}`, {
          // "Sam's Club Barra", "Sams Bauru", "SC Presidente Prudente" → "Sam's Barra"...
          name: `Sam's ${p.friendlyName.replace(/^\s*(sam\W?s(\s+club)?|sc)\s+/i, '').trim()}`,
          city: a.city, state: a.state, street: a.number ? `${a.street}, ${a.number}` : a.street,
          neighborhood: a.neighborhood ?? '', postal_code: a.postalCode,
          // O formulário de loja usa o nome como o site escreve.
          nomeNoSite: p.friendlyName,
        });
      }
    }
    if (!achados.size) throw new Error("O site do Sam's Club não devolveu nenhum clube");
    this.cookies = new Map();
    return nomearLojas([...achados.values()]).map((l) => ({ ...l, rede: 'sams', id: `sams-${l.id.replace(/^sam-?s-/, '')}` }));
  }

  /** Escolhe uma loja de retirada (item de lojasDeRetirada), como o seletor do site faz. */
  async definirLoja(loja) {
    const cep = formatarCep(loja.cep_clique_retire || loja.postal_code);
    await this.requisitar('/');
    const dados = await this.postar('set-regionalization', {
      CEP: cep,
      name: loja.nomeNoSite ?? loja.name,
      city: loja.city,
      state: loja.state,
      postal_code: cep,
    });
    const r = dados?.data?.result;
    if (!r?.regionId || r.regionContextProps?.deliveryType !== 'pickup') {
      throw new Error(`O site não aceitou a loja ${loja.nomeNoSite ?? loja.name}`);
    }
    return { cep: loja.postal_code, regiao: r.regionId, endereco: `${loja.street}, ${loja.neighborhood} - ${loja.city}` };
  }

  /** Uma página de listagem de categoria (página começa em 1). */
  async listagem(caminho, { pagina = 1, porPagina = 100 } = {}) {
    const rota = 'routes/category-search';
    // Ordem por nome: a ordem padrão (relevância) muda entre uma página e
    // outra, e aí produtos se repetem e outros somem da varredura.
    const url = `${caminho}.data?page=${pagina}&count=${porPagina}&sort=name_asc&_routes=${encodeURIComponent(rota)}`;
    const dados = decodificarResposta(await this.requisitar(url))?.[rota]?.data;
    if (!dados) throw new Error(`Resposta sem dados de listagem em ${caminho}`);
    return {
      // Endereço inválido devolve o catálogo inteiro com breadcrumb vazio.
      valida: Array.isArray(dados.breadcrumb) && dados.breadcrumb.length > 0,
      total: dados.totalCount ?? 0,
      produtos: dados.products ?? [],
      ultimaPagina: dados.pagination?.last?.index ?? 0,
    };
  }

  /** Árvore de categorias, pelo sitemap público. */
  async categorias() {
    const indice = await this.requisitar('/sitemap.xml');
    const arquivos = [...indice.matchAll(/<loc>([^<]*\/sitemap\/category-\d+\.xml)<\/loc>/g)].map((m) => m[1]);
    const caminhos = new Set();
    for (const arq of arquivos) {
      const xml = await this.requisitar(arq);
      for (const m of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
        if (!m[1].startsWith(this.base + '/')) continue;
        const caminho = (this.rede.prefixoCategoria ?? '') + m[1].slice(this.base.length).replace(/\/$/, '');
        if (caminho.startsWith('/categoria/') && !this.rede.ignorar?.some((x) => caminho.startsWith(x))) caminhos.add(caminho);
      }
    }
    return [...caminhos].sort();
  }

  /**
   * Códigos de barras (EAN) dos produtos, pela busca pública do catálogo da
   * plataforma (VTEX), 50 por vez. Servem para achar o mesmo produto em
   * outra rede. Devolve { productId: [eans] }.
   */
  async codigosDeBarras(ids, { aoAvancar } = {}) {
    const saida = {};
    for (let i = 0; i < ids.length; i += 50) {
      const lote = ids.slice(i, i + 50);
      const consulta = lote.map((id) => `fq=productId:${encodeURIComponent(id)}`).join('&');
      const texto = await this.requisitar(
        `https://${this.rede.vtex}.vtexcommercestable.com.br/api/catalog_system/pub/products/search?${consulta}&_from=0&_to=49`,
        { headers: { Accept: 'application/json' } },
      );
      let produtos;
      try { produtos = JSON.parse(texto); } catch { produtos = null; }
      if (!Array.isArray(produtos)) throw new Error('A busca de códigos de barras não devolveu uma lista');
      for (const id of lote) saida[id] = [];
      for (const p of produtos) {
        saida[p.productId] = [...new Set((p.items ?? []).map((it) => it.ean).filter(Boolean))];
      }
      aoAvancar?.(Math.min(i + 50, ids.length), ids.length);
    }
    return saida;
  }
}
