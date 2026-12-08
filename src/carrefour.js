// Cliente do mercado.carrefour.com.br.
//
// Lê só o que o site entrega para qualquer visitante: as páginas públicas de
// categoria (no formato `.data`, o mesmo que o próprio site busca ao navegar)
// e o formulário de CEP. Vai devagar, uma requisição por vez, e PARA se o
// site pedir verificação de humano — não tenta contornar.

import { decodificarResposta } from './turbo-stream.js';
import { nomearLojas } from './formato.js';

const BASE = 'https://mercado.carrefour.com.br';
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
  constructor({ pausaMs = 1200, log = console.log } = {}) {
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
    const url = caminho.startsWith('http') ? caminho : BASE + caminho;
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
      headers: { Origin: BASE, Referer: BASE + '/' },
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
    await this.requisitar('/');
    const dados = await this.postar('stores-from-pickups', {});
    const lojas = dados?.result?.stores ?? dados?.data?.result?.stores;
    if (!Array.isArray(lojas)) throw new Error('O site não devolveu a lista de lojas de retirada');
    return nomearLojas(lojas); // cada uma ganha `nome` único e `id`
  }

  /** Escolhe uma loja de retirada (item de lojasDeRetirada), como o seletor do site faz. */
  async definirLoja(loja) {
    const cep = formatarCep(loja.cep_clique_retire || loja.postal_code);
    await this.requisitar('/');
    const dados = await this.postar('set-regionalization', {
      CEP: cep,
      name: loja.name,
      city: loja.city,
      state: loja.state,
      postal_code: cep,
    });
    const r = dados?.data?.result;
    if (!r?.regionId || r.regionContextProps?.deliveryType !== 'pickup') {
      throw new Error(`O site não aceitou a loja ${loja.name}`);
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
      for (const m of xml.matchAll(/<loc>https:\/\/mercado\.carrefour\.com\.br(\/categoria\/[^<]+)<\/loc>/g)) {
        caminhos.add(m[1].replace(/\/$/, ''));
      }
    }
    return [...caminhos].sort();
  }
}
