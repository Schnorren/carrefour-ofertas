// Cliente do atacadao.com.br. O site é outra plataforma (VTEX FastStore), então
// lojas, categorias e listagens são lidas de outro jeito:
//
//   lojas      → a lista que o site usa (store-info), com o id de vendedor de cada uma
//   listagens  → a mesma consulta GraphQL (ProductsQuery) que a página faz,
//                com a loja junto
//
// Os produtos saem daqui no mesmo formato dos do Carrefour e do Sam's, para o
// resto (normalizar.js, a tela) não precisar saber a diferença. As pausas, as
// novas tentativas e a parada na verificação de humano são as de Carrefour.

import { Carrefour } from './carrefour.js';
import { nomearLojas } from './formato.js';

const LOJAS = 'https://bff-frontend-api.cloud.carrefour.com.br/api/v1/store-info';

const regiaoDe = (vendedor) => Buffer.from(`SW#${vendedor}`).toString('base64');

/** "CAMPO GRANDE" → "Campo Grande"; o que já tem minúsculas fica como está. */
const capitalizar = (s) =>
  s !== s.toUpperCase() ? s : s.toLowerCase().replace(/(^|\s)(?!d[aeo]s?\s)\S/g, (c) => c.toUpperCase());

/** "Loja - Taipas", "Atacadao - Dourados", "Sertório" → "Taipas", "Dourados", "Sertório". */
const nomeCurto = (s) => s.replace(/^\s*(loja|atacad[aã]o|atacado)\s*-?\s*/i, '').replace(/,/g, ' ').replace(/\s+/g, ' ').trim();

/** Uma loja da lista do site → o formato das outras redes. */
export function lojaDoSite(l) {
  const nome = nomeCurto(l.storeName) || l.accountName;
  return {
    rede: 'atacadao',
    name: `Atacadão ${nome}`,
    // Algumas lojas vêm sem endereço: o nome costuma ser a cidade.
    city: capitalizar((l.city || nome).trim()),
    state: l.uf,
    street: (l.street || 'Endereço não informado no site').trim(),
    neighborhood: (l.neighborhood || l.uf).trim(),
    postal_code: l.postalCode || '',
    vendedor: l.accountName,
  };
}

/** Um produto da consulta GraphQL → o formato da listagem do Carrefour. */
export function produtoDoNo(no, vendedor) {
  // Faixas de preço: a unidade avulsa e, às vezes, "a partir de N".
  const faixas = [...(no.offers?.offers ?? [])].filter((o) => o.price > 0).sort((a, b) => a.minQuantity - b.minQuantity);
  const [avulso] = faixas;
  if (!avulso) return null;
  const melhor = faixas.reduce((a, b) => (b.price < a.price ? b : a));
  const trilha = (no.breadcrumbList?.itemListElement ?? []).slice(0, -1).map((x) => x.name);
  return {
    productId: no.isVariantOf?.productGroupID ?? no.id,
    productName: no.isVariantOf?.name ?? no.name,
    brand: no.brand?.name ?? '',
    link: `/${no.slug}/p`,
    categories: [`/${trilha.join('/')}/`],
    items: [{
      itemId: no.sku,
      measurementUnit: no.measurementUnit ?? 'un',
      images: [{ imageUrl: no.image?.[0]?.url ?? null }],
      sellers: [{
        sellerId: vendedor,
        sellerName: 'Atacadão',
        // A consulta só traz o que a loja tem (o site esconde os esgotados).
        commertialOffer: { Price: avulso.price, ListPrice: avulso.listPrice, AvailableQuantity: 1 },
        dualPrice: melhor.minQuantity > 1 && melhor.price < avulso.price
          ? { enabled: true, lowPrice: { price: melhor.price, minQuantity: melhor.minQuantity } }
          : null,
      }],
    }],
  };
}

export class Atacadao extends Carrefour {
  constructor(opcoes = {}) {
    super({ ...opcoes, rede: 'atacadao' });
    this.vendedor = null;
  }

  /**
   * Lojas do Brasil todo. Só as do tipo "loja": os pontos do tipo "atacado"
   * não mostram nenhum produto no site.
   */
  async lojasDeRetirada() {
    const texto = await this.requisitar(LOJAS, { headers: { Accept: 'application/json', Origin: this.base, Referer: this.base + '/' } });
    let lista;
    try { lista = JSON.parse(texto); } catch { lista = null; }
    if (!Array.isArray(lista)) throw new Error('O site do Atacadão não devolveu a lista de lojas');
    const lojas = lista.filter((l) => l.type === 'loja' && /^atacadaobr\d+$/.test(l.accountName)).map(lojaDoSite);
    const repetidos = new Set(lojas.map((l) => l.name).filter((n, i, a) => a.indexOf(n) !== i));
    // Duas lojas com o mesmo nome e sem endereço: entra o número delas.
    const numero = (l) => l.vendedor.replace('atacadaobr', '');
    for (const l of lojas) if (repetidos.has(l.name) && !l.postal_code) l.name = `${l.name} ${numero(l)}`;
    return nomearLojas(lojas).map((l) => ({ ...l, id: `atacadao-${numero(l)}` }));
  }

  /** Escolhe a loja: no Atacadão ela vai em cada consulta, não na sessão. */
  async definirLoja(loja) {
    this.vendedor = loja.vendedor;
    return { cep: loja.postal_code, regiao: regiaoDe(loja.vendedor), endereco: `${loja.street}, ${loja.neighborhood} - ${loja.city}` };
  }

  async definirCep() {
    throw new Error('O Atacadão só é lido por loja, não por CEP de entrega');
  }

  /** Uma página de listagem de categoria (/categoria/departamento/categoria/…). */
  async listagem(caminho, { pagina = 1, porPagina = 100 } = {}) {
    if (!this.vendedor) throw new Error('Escolha uma loja do Atacadão antes de ler as listagens');
    const niveis = caminho.split('/').filter(Boolean).slice(1);
    const variaveis = {
      first: porPagina,
      after: String((pagina - 1) * porPagina),
      sort: 'name_asc',
      term: '',
      selectedFacets: [
        ...niveis.map((value, i) => ({ key: `category-${i + 1}`, value })),
        { key: 'channel', value: JSON.stringify({ salesChannel: '1', seller: this.vendedor, regionId: regiaoDe(this.vendedor) }) },
        { key: 'locale', value: 'pt-BR' },
      ],
    };
    const texto = await this.requisitar(`/api/graphql?operationName=ProductsQuery&variables=${encodeURIComponent(JSON.stringify(variaveis))}`);
    let resposta;
    try { resposta = JSON.parse(texto); } catch { resposta = null; }
    const produtos = resposta?.data?.search?.products;
    if (!produtos) {
      const motivo = resposta?.errors?.[0]?.message?.slice(0, 160) ?? 'resposta sem produtos';
      throw new Error(`O Atacadão não devolveu a listagem de ${caminho}: ${motivo}`);
    }
    const total = produtos.pageInfo?.totalCount ?? 0;
    return {
      valida: true,
      total,
      produtos: produtos.edges.map((e) => produtoDoNo(e.node, this.vendedor)).filter(Boolean),
      ultimaPagina: Math.ceil(total / porPagina),
    };
  }

  /** Árvore de categorias pelo sitemap, no mesmo formato /categoria/… das outras redes. */
  async categorias() {
    const indice = await this.requisitar('/sitemap.xml');
    const caminhos = new Set();
    for (const [, arquivo] of indice.matchAll(/<loc>([^<]*\/sitemap\/category-\d+\.xml)<\/loc>/g)) {
      const xml = await this.requisitar(arquivo);
      for (const [, url] of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
        if (url.startsWith(this.base + '/')) caminhos.add('/categoria' + url.slice(this.base.length).replace(/\/$/, ''));
      }
    }
    return [...caminhos].sort();
  }
}

/** O cliente certo para a rede. */
export const clienteDaRede = (opcoes = {}) => (opcoes.rede === 'atacadao' ? new Atacadao(opcoes) : new Carrefour(opcoes));
