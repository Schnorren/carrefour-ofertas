// Transforma o produto do site num registro simples, e interpreta os selos
// de promoção ("Leve 4 Pague 2", "2ª unidade 50%"...) num desconto efetivo.
//
// Este arquivo vai embutido na tela (sem os `export`): não pode importar nada.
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

/**
 * Código de barras (GTIN/EAN) válido, sem zeros à esquerda; null se não for um.
 * Códigos internos de loja (prefixo 2, ex.: produto pesado) não servem para
 * achar o mesmo produto em outra rede.
 */
export function gtin(codigo) {
  const d = String(codigo ?? '').replace(/\D/g, '');
  if (![8, 12, 13, 14].includes(d.length)) return null;
  const digitos = [...d].map(Number);
  const verificador = digitos.pop();
  const soma = digitos.reverse().reduce((s, n, i) => s + n * (i % 2 ? 1 : 3), 0);
  if ((10 - (soma % 10)) % 10 !== verificador) return null;
  const limpo = d.replace(/^0+/, '');
  if (limpo.length < 8 || (limpo.length === 13 && limpo.startsWith('2'))) return null;
  return limpo;
}

/**
 * Quantidade e tamanho escritos no nome: "Pack com 5 Unidades 125g" →
 * { qtd: 5, tam: 125 }; "Lata 2x285g" → { qtd: 2, tam: 285 }; "Shoyu 1l" →
 * { qtd: 1, tam: 1000 }. Tamanho em g ou ml; null se o nome não diz.
 */
export function embalagem(nome) {
  const t = String(nome ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/(\d),(\d)/g, '$1.$2');
  const m =
    t.match(/\b(?:pack|kit|fardo|leve)\s*(?:com|c\/)?\s*(\d+)/) ||
    t.match(/\b(\d+)\s*(?:unidades|unids?\b|un\.|caixas|latas|garrafas|pacotes|potes|vidros|frascos)/) ||
    t.match(/\b(\d+)\s*x\s*\d/);
  const qtd = m ? Number(m[1]) : 1;
  const x = t.match(/(\d+(?:\.\d+)?)\s*(kg|g|gr|grs|gramas|ml|l|lt|lts|litros?)\b/);
  const tam = x ? Number(x[1]) * (/^(kg|l|lt|lts|litro|litros)$/.test(x[2]) ? 1000 : 1) : null;
  return { qtd: qtd > 0 ? qtd : 1, tam };
}

/**
 * Dois produtos com o mesmo código de barras só são o mesmo se o nome não
 * disser outro tamanho e, quando diz outra quantidade, se o preço também não
 * for muito diferente: o Sam's vende fardos e packs que às vezes levam o
 * código do item avulso ("Pack com 5 Unidades 125g" a R$ 52 contra a lata
 * de 125g a R$ 8). "10x11g" e "110g" são o mesmo tamanho. Preço mais de
 * 3 vezes diferente entre as redes também é embalagem diferente.
 */
export function mesmaEmbalagem(nomeA, precoA, nomeB, precoB) {
  const a = embalagem(nomeA), b = embalagem(nomeB);
  const perto = (x, y) => Math.abs(x - y) <= 0.05 * Math.max(x, y);
  if (a.tam && b.tam) {
    const tamanhosA = [a.tam, a.tam * a.qtd], tamanhosB = [b.tam, b.tam * b.qtd];
    if (!tamanhosA.some((x) => tamanhosB.some((y) => perto(x, y)))) return false;
  }
  if (!precoA || !precoB || !isFinite(precoA) || !isFinite(precoB)) return true;
  // Mesma quantidade no nome: até 3 vezes de diferença ainda é preço (o
  // Sam's às vezes nem escreve que é caixa). Outra quantidade: até 1,6.
  const razao = Math.max(precoA, precoB) / Math.min(precoA, precoB);
  return razao < (a.qtd === b.qtd ? 3 : 1.6);
}

/** Junta listas de códigos de barras, só os válidos, sem repetir. */
export const juntarEans = (...listas) => [...new Set(listas.flat().map(gtin).filter(Boolean))];

/** `rede`: { id, base } (de REDES, em carrefour.js). */
export function normalizar(produto, origem, rede = { id: 'carrefour', base: 'https://mercado.carrefour.com.br' }) {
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

  // O Sam's põe o EAN no fim do endereço do produto; o Carrefour põe um
  // código interno (que não passa na conta do dígito verificador).
  const eans = juntarEans(produto.link?.match(/-(\d{12,14})\/p$/)?.[1], produto.productReference);

  const registro = {
    id: rede.id === 'carrefour' ? String(produto.productId) : `${rede.id}-${produto.productId}`,
    rede: rede.id,
    sku: item.itemId,
    nome: produto.productName,
    marca: produto.brand ?? '',
    departamento: categorias[0] ?? '',
    categoria: categorias[1] ?? '',
    subcategoria: categorias[2] ?? '',
    link: rede.base + produto.link,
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
    eans,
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
