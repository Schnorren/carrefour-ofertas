// Transforma o produto do site num registro simples, e interpreta os selos
// de promoção ("Leve 4 Pague 2", "2ª unidade 50%"...) num desconto efetivo.

const BASE = 'https://mercado.carrefour.com.br';
const arred = (n, casas = 2) => Math.round(n * 10 ** casas) / 10 ** casas;

/**
 * Lê o texto de um selo e devolve a regra de leve-mais-pague-menos, se houver.
 * `fator` = quanto se paga por unidade, em relação ao preço normal, levando
 * a quantidade mínima (Leve 4 Pague 2 → 0,5).
 */
export function interpretarSelo(texto) {
  const t = (texto ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

  let m = t.match(/leve\s*(\d+)\s*(?:un\w*\s*)?,?\s*pague\s*(\d+)/);
  if (m) {
    const leve = +m[1];
    const pague = +m[2];
    if (leve > pague && pague > 0) {
      return { tipo: 'leve-pague', leve, pague, fator: pague / leve, rotulo: `Leve ${leve} Pague ${pague}` };
    }
  }

  // "2ª unidade com 50% off", "na 3a unidade 30% de desconto", "2 un. 50% off na segunda"
  m = t.match(/(\d+)\s*[ªaº°o]?\s*(?:un\w*\.?)\s*(?:com|por|c\/|tem|sai|ganha)?\s*(\d+)\s*%/);
  if (!m) {
    const m2 = t.match(/(\d+)\s*%\s*(?:off|de desconto|desc\.?)?\s*(?:na|no)\s*(\d+)\s*[ªaº°o]?\s*(?:un\w*)/);
    if (m2) m = [m2[0], m2[2], m2[1]];
  }
  if (m) {
    const n = +m[1];
    const pct = +m[2];
    if (n >= 2 && pct > 0 && pct <= 100) {
      return {
        tipo: 'n-unidade',
        leve: n,
        pctNaUltima: pct,
        fator: (n - pct / 100) / n,
        rotulo: `${n}ª unidade ${pct}% off`,
      };
    }
  }

  // "Leve 3 por R$ 10" — o fator depende do preço; resolvido em normalizar().
  m = t.match(/leve\s*(\d+)\s*(?:un\w*\s*)?(?:por|=)\s*r?\$?\s*(\d+(?:[.,]\d{1,2})?)/);
  if (m) return { tipo: 'leve-por', leve: +m[1], total: +m[2].replace(',', '.'), rotulo: `Leve ${m[1]} por R$ ${m[2]}` };

  // "10% OFF EM NOSSOS CARTOES": só pagando com o cartão Carrefour.
  m = t.match(/(\d+)\s*%\s*(?:off|de desconto|desc)?\s*(?:em|nos|no|com)?\s*(?:nossos?\s*)?cart(?:oes|ao)/);
  if (m) return { tipo: 'cartao', pct: +m[1], rotulo: `${m[1]}% off no cartão Carrefour` };

  // "15% DESC OFF" é só o rótulo do desconto que já está no preço.
  if (/^\d+\s*%\s*desc/.test(t)) return null;

  if (/compre junto/.test(t)) return { tipo: 'compre-junto', rotulo: 'Compre junto' };
  return null;
}

function arvoreDeCategorias(produto) {
  const caminhos = produto.categories ?? [];
  const maisLongo = caminhos.reduce((a, b) => (b.split('/').length > a.split('/').length ? b : a), caminhos[0] ?? '');
  return maisLongo.split('/').filter(Boolean);
}

export function normalizar(produto, origem) {
  const item = produto.items?.[0];
  if (!item) return null;
  const vendedor = item.bestSeller ?? item.sellers?.[0];
  const oferta = vendedor?.commertialOffer ?? {};

  const preco = oferta.Price ?? oferta.spotPrice ?? null;
  const precoDe = oferta.ListPrice && oferta.ListPrice > (preco ?? 0) ? oferta.ListPrice : preco;

  const selos = (item.stamps?.length ? item.stamps : item.stamp ? [item.stamp] : [])
    .filter((s) => s?.stampText)
    .map((s) => ({ texto: s.stampText.trim(), tipo: s.type ?? null, cor: s.colorBackground ?? null }));

  // "Preço duplo": a partir de N unidades, cada uma sai por X.
  const duplo = vendedor?.dualPrice;
  const precoAtacado = duplo?.enabled && duplo.lowPrice?.price && preco && duplo.lowPrice.price < preco
    ? { leve: duplo.lowPrice.minQuantity, preco: duplo.lowPrice.price }
    : null;

  const categorias = arvoreDeCategorias(produto);

  const registro = {
    id: produto.productId,
    sku: item.itemId,
    nome: produto.productName,
    marca: produto.brand ?? '',
    departamento: categorias[0] ?? '',
    categoria: categorias[1] ?? '',
    subcategoria: categorias[2] ?? '',
    link: BASE + produto.link,
    imagem: item.images?.[0]?.imageSmallURL ?? item.images?.[0]?.imageUrl ?? null,
    unidade: item.measurementUnit ?? 'un',
    vendedor: vendedor?.sellerName ?? '',
    disponivel: (oferta.AvailableQuantity ?? 0) > 0,
    preco,
    precoDe,
    precoPix: oferta.spotPrice && oferta.spotPrice < preco ? oferta.spotPrice : null,
    selos,
    precoAtacado,
    patrocinado: !!produto.sponsored,
    origem,
  };
  return calcularOfertas(registro);
}

/** Preço que um visitante sem CEP vê, tirado do produto cru da listagem. */
export function precoDoProduto(produto) {
  const item = produto.items?.[0];
  const vendedor = item?.bestSeller ?? item?.sellers?.[0];
  const preco = vendedor?.commertialOffer?.Price;
  return preco > 0 ? preco : null;
}

/**
 * Desconto no preço, promoções e desconto efetivo a partir dos campos do
 * registro. Roda também na tela (vai embutido em dados/ofertas.html), com
 * os campos de cada loja; `precoDe` ausente = igual ao preço.
 *
 * `precoSemCep` é o preço do site sem CEP definido. Quando o preço do CEP
 * é menor, o site não mostra "de/por" (a região simplesmente tem outro
 * preço), mas a diferença conta como desconto: `descontoRegionalPct`.
 */
export function calcularOfertas(r) {
  const preco = r.preco ?? null;
  const precoDe = r.precoDe != null && r.precoDe > (preco ?? 0) ? r.precoDe : preco;
  const descontoPct = preco && precoDe > preco ? arred((1 - preco / precoDe) * 100, 1) : 0;
  const precoSemCep = r.precoSemCep ?? null;
  const descontoRegionalPct = preco && precoSemCep && precoSemCep > preco
    ? arred((1 - preco / precoSemCep) * 100, 1)
    : 0;
  // Base do desconto total: o maior entre o "de" do CEP e o preço sem CEP.
  const precoReferencia = descontoRegionalPct > 0 ? Math.max(precoDe ?? 0, precoSemCep) : precoDe;
  const promos = [];
  const selos = (r.selos ?? []).map((s) => ({
    ...s,
    // Lido = virou promoção, ou é só o rótulo do desconto que já está no preço.
    lido: !!interpretarSelo(s.texto) || /^\s*\d+\s*%\s*desc/i.test(s.texto),
  }));
  for (const s of selos) {
    const p = interpretarSelo(s.texto);
    if (!p) continue;
    if (p.tipo === 'leve-por' && preco) p.fator = p.total / p.leve / preco;
    promos.push(p);
  }
  if (r.precoAtacado && preco) {
    const { leve: n, preco: x } = r.precoAtacado;
    promos.push({
      tipo: 'a-partir-de',
      leve: n,
      precoUnidade: x,
      fator: x / preco,
      rotulo: `A partir de ${n} un.: R$ ${x.toFixed(2).replace('.', ',')} cada`,
    });
  }
  // A regra de quantidade mais vantajosa por unidade é a que vale para o
  // desconto efetivo. Desconto no cartão não entra: depende de como se paga.
  const promo = promos.filter((p) => p.fator).sort((a, b) => a.fator - b.fator)[0] ?? null;
  const fator = promo?.fator && promo.fator < 1 ? promo.fator : 1;
  const precoEfetivo = preco != null ? arred(preco * fator) : null;
  const descontoEfetivoPct = precoReferencia && precoEfetivo != null && precoReferencia > precoEfetivo
    ? arred((1 - precoEfetivo / precoReferencia) * 100, 1)
    : 0;
  return {
    ...r,
    precoDe,
    descontoPct,
    precoSemCep,
    descontoRegionalPct,
    precoReferencia,
    economia: precoReferencia && preco ? arred(Math.max(precoReferencia - preco, 0)) : 0,
    selos,
    promos,
    promo,
    precoEfetivo,
    descontoEfetivoPct,
  };
}
