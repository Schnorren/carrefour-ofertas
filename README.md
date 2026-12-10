# Ofertas Carrefour, Sam's Club e Atacadão

Lê o catálogo inteiro do [mercado.carrefour.com.br](https://mercado.carrefour.com.br/), do
[samsclub.com.br](https://www.samsclub.com.br/) e do [atacadao.com.br](https://www.atacadao.com.br/)
nas lojas que você escolher, em qualquer lugar do Brasil, e abre uma tela para filtrar, ordenar e
comparar os preços, coisa que os sites não fazem direito. Com mais de uma rede carregada, o mesmo
produto aparece com o preço de cada uma lado a lado.

O site cobra preços diferentes em cada loja e não mostra a diferença como desconto. Um mesmo
drink em lata custava R$ 1,95 numa loja de Porto Alegre e R$ 6,99 em outras três da mesma
região; sem escolher loja, o site mostrava R$ 4,99. A tela mostra o preço de cada loja lado a
lado e separa esses casos.

## Instalar

Precisa só do [Node.js](https://nodejs.org/) 22 ou mais novo (Windows, Mac ou Linux). Não tem
outras dependências.

```bash
git clone https://github.com/Schnorren/carrefour-ofertas.git
cd carrefour-ofertas
npm start
```

## Usar

O `npm start` abre a tela no navegador, em http://localhost:3210. Na primeira vez ela está vazia:

1. Clique em **Lojas…**. Aparecem as lojas de retirada do Carrefour (135 em 14 estados), os
   clubes do Sam's Club (48 em 14 estados) e as lojas do Atacadão (260 no Brasil todo). Filtre pela
   rede, pelo seu estado ou busque pela cidade ou bairro.
2. Marque as lojas que quer comparar. Se não houver loja de retirada perto de você, adicione o
   **CEP de entrega** da sua casa: aí vale o preço de entrega desse CEP.
3. Clique em **Carregar**. Cada loja do Carrefour leva uns 7 minutos, cada Atacadão uns 4 e cada
   clube do Sam's uns 2, mais alguns minutos no fim para comparar com o preço sem CEP (Carrefour e
   Sam's). Na primeira vez que duas redes ficam juntas, a varredura busca também o código de barras
   dos produtos (uns 10 minutos, só uma vez). O andamento aparece na janela; dá para fechar a janela e seguir usando a
   tela, parar e continuar depois.

Para mudar depois, abra **Lojas…** de novo. Lojas novas são lidas; as já carregadas ficam como
estão (marque "Ler de novo as já carregadas" para atualizar os preços delas); as desmarcadas
saem da tela na hora.

Preços e promoções mudam o tempo todo: carregue de novo antes de ir às compras.

### Pelo terminal

O `config.json` lista **todas as lojas de retirada do Carrefour, todos os clubes do Sam's Club e
todas as lojas do Atacadão**.
Para escolher sem a tela, troque `"carregar": false` por `true` nas lojas que quiser e ponha CEPs
de entrega (do Carrefour) em `"ceps"`. A tela grava a escolha ali também.

```json
{
  "lojas": [
    {
      "id": "hiper-partenon",
      "rede": "carrefour",
      "nome": "Hiper Partenon",
      "cidade": "Porto Alegre",
      "uf": "RS",
      "endereco": "Rua Albion, Partenon",
      "carregar": true
    },
    {
      "id": "sams-porto-alegre",
      "rede": "sams",
      "nome": "Sam's Porto Alegre",
      "cidade": "Porto Alegre",
      "uf": "RS",
      "endereco": "Avenida Sertório, 6600, Sarandi",
      "carregar": true
    }
  ],
  "ceps": ["01310100"]
}
```

A lista é conferida com os sites a cada uso (`npm start`, `npm run varrer`, `npm run lojas`): loja
nova entra com `false` e loja que fechou sai. A dos clubes do Sam's é buscada uma vez por semana
(leva uns 40 s) e fica em `dados/lojas-sams.json`.

```bash
npm run lojas                                     # atualiza a lista em config.json e mostra todas
npm run varrer                                    # lê as lojas marcadas e os CEPs de config.json
npm run abrir                                     # abre a tela direto do disco (sem o botão Lojas…)
npm run varrer -- --listar-lojas "campinas"       # lojas de uma cidade, estado ou bairro
npm run varrer -- --lojas "Hiper Osasco - Vila Yara,Hiper Barueri"
npm run varrer -- --lojas "Hiper Cristal,Sam's Barra Shopping Sul,Atacadão Sertório"   # redes juntas
npm run varrer -- --cep 01310100,90670001         # preço de entrega em CEPs
npm run varrer -- --lojas "Hiper Canoas" --manter hiper-cristal   # lê uma e mantém outra já carregada
npm run varrer -- --pausa 2500          # mais devagar (ms entre requisições; padrão 1200)
npm run varrer -- --continuar           # retoma uma varredura que parou no meio
npm run varrer -- --departamento bebidas  # só um departamento (para testar)
npm run varrer -- --sem-comparar        # não busca o preço sem CEP
npm run regerar                          # refaz a tela com os dados já baixados
PORTA=8080 npm start                     # a tela em outra porta
```

Quando o site tem duas lojas com o mesmo nome (há dois "Hiper Osasco"), o bairro entra no nome:
`--listar-lojas` mostra como escrever.

## O que a tela faz

- **Lojas**: marque quais lojas entram (nenhuma = todas). Cada produto aparece uma vez, com o menor
  preço entre as marcadas, e o card mostra o preço em cada loja, de todas as redes.
  **Só produtos em mais de uma rede** deixa só os que dá para comparar entre redes, e o atalho
  "Comparar redes" mostra primeiro os que estão bem mais baratos numa delas. O tipo de oferta **mais barato que
  nas outras lojas** pega o produto cuja loja está abaixo da mais barata entre as outras (ex.: um chá
  a R$ 0,98 numa loja e R$ 4,39 nas outras três).
- **Tipo de oferta**, combináveis com "qualquer um" (OU) ou "todos" (E):
  desconto no preço · Leve X Pague Y · Xª unidade com % off · mais barato a partir de N unidades ·
  Leve N por R$ · % off no cartão Carrefour · Compre junto · **mais barato que sem CEP** ·
  **mais barato que nas outras lojas**. Dá também para escolher uma regra exata ("Leve 4 Pague 2").
- **Nível de desconto no preço** (ex.: só descontos ≥ 30%), que vale só para essa condição; e um
  **desconto total mínimo** geral, que soma a promoção de quantidade.
  O desconto total calcula o desconto por unidade: Leve 4 Pague 2 = 50%; preço de R$ 3,99 que cai para
  R$ 3,19 a partir de 12 unidades = 20%; e soma com o desconto do preço quando há os dois.
- **Mais barato que sem CEP**: produtos cujo preço na loja é menor que o do site sem loja nem CEP
  (ex.: R$ 1,95 na loja e R$ 4,99 sem CEP = −60,9%). O site não marca isso como desconto (na loja o
  "de" e o "por" são iguais), então a varredura busca o preço sem CEP numa passada final. Tem nível
  mínimo próprio (ex.: só ≥ 30%), atalho e ordenação. No desconto total, a base passa a ser o maior
  entre o "de" da loja e o preço sem CEP.
- **Tipo de produto**: departamento › categoria › subcategoria, e marca.
- **Preço** mínimo e máximo, só com estoque, só vendido pela própria loja (sem marketplace).
- **Ordenação em dois níveis** (ex.: tipo de produto, depois maior desconto). Na tabela, clicar no
  cabeçalho ordena.
- **Filtros salvos** com nome (ficam no navegador) e **atalhos** prontos.
- O filtro atual fica no endereço da página: dá para guardar nos favoritos.
- **Baixar CSV** do que está filtrado (abre no Excel).

## Como funciona

- O Sam's Club é do Grupo Carrefour e o site dele é o mesmo por baixo: as mesmas listagens e o
  mesmo formulário de loja. O que muda é o endereço, as categorias e a lista de clubes: o site só
  mostra os clubes perto de um CEP, então a lista sai de uma busca por CEPs de várias regiões.
  Os preços do Sam's são os de sócio (só sócio compra lá).
- O Atacadão usa outra plataforma (`src/atacadao.js`). A lista de lojas é a que o próprio site usa
  (`bff-frontend-api.cloud.carrefour.com.br/api/v1/store-info`) e as listagens vêm da consulta
  GraphQL da página (`/api/graphql`, `ProductsQuery`), com a loja junto. Entram só as lojas do tipo
  "loja": os pontos "atacado" não mostram produtos. O preço "a partir de N unidades" vira o filtro
  de mesmo nome. Sem loja escolhida o site mostra quase nada, então não há comparação com o preço
  sem CEP, e não há preço por CEP de entrega.
- Para achar o mesmo produto em outra rede, a varredura busca o código de barras (EAN) de cada
  produto na busca pública do catálogo da plataforma das lojas (VTEX,
  `*.vtexcommercestable.com.br/api/catalog_system/pub/products/search`), 50 por vez; o Sam's
  também põe o código no endereço do produto. Os códigos ficam em `dados/eans.json` e só os de
  produtos novos são buscados de novo. Produtos com o mesmo código viram um só na tela, com o
  link e o preço sem CEP de cada rede. Embalagens diferentes (o Sam's vende muito em fardo) têm
  outro código e ficam separadas.

- A loja é escolhida como no seletor "retire na loja" do site: a lista (todas as lojas do Brasil)
  vem de `/action/stores-from-pickups` (no Sam's, `/action/sams-stores-from-pickups`, por CEP) e a escolha vai para `/action/set-regionalization` (o mesmo
  formulário do CEP de entrega). O site devolve a região, e todas as páginas seguintes vêm com o preço e o
  estoque daquela loja. Cada loja é lida numa sessão própria; duas que caiam na mesma região são
  lidas uma vez só.
- As listagens são lidas em ordem de nome (`sort=name_asc`): na ordem padrão a paginação muda
  entre uma página e outra, e produtos se repetem enquanto outros somem.
- Produto esgotado numa loja some da listagem dela; no card aparece "não vende".
- Os produtos vêm das páginas públicas de categoria, no formato `.data` que o próprio site carrega
  ao navegar (React Router, codificado em "turbo-stream" — ver `src/turbo-stream.js`).
- A lista de categorias vem do `sitemap.xml` público.
- Depois das lojas, uma sessão sem CEP (uma por rede) relê as listagens dos departamentos que
  tiveram produtos e guarda só o preço (`precoSemCep`) de quem existe nas lojas. Produtos que só aparecem
  na região ficam sem comparação. A diferença vale para os dois lados: há produtos mais caros na
  loja, e esses não contam como desconto.
- O servidor do `npm start` só atende no próprio computador (127.0.0.1).
- Cada listagem tem teto de 50 páginas; com 100 produtos por página, uma categoria com mais de
  5.000 produtos é dividida nas subcategorias.
- Uma requisição por vez, com pausa. Se o site pedir verificação de humano (Cloudflare), a
  varredura **para** e salva o progresso; não tenta contornar. Espere uns minutos e use
  `--continuar`.

## Arquivos

| Arquivo | O que é |
|---|---|
| `src/servidor.js` | `npm start`: serve a tela e roda a varredura das lojas escolhidas nela |
| `src/varrer.js` | o comando de varredura |
| `src/carrefour.js` | cliente dos sites do Carrefour e do Sam's (loja, CEP, listagens, categorias, códigos de barras, pausas) |
| `src/atacadao.js` | cliente do site do Atacadão (lojas, categorias, listagens), no mesmo formato |
| `src/lojas.js` | lista de lojas das três redes (a do Sam's guardada por 7 dias) |
| `src/normalizar.js` | produto do site → registro simples; lê os selos de promoção (o cálculo vai embutido na tela) |
| `src/formato.js` | monta `produtos.json`: catálogo uma vez, preço por loja; converte o formato antigo |
| `config.json` | todas as lojas das três redes, com `"carregar"` marcando as escolhidas, e os CEPs |
| `src/config.js` | lê, grava e sincroniza o `config.json` com a lista do site |
| `src/navegador.js` | abre a tela no navegador (Windows, WSL, Mac, Linux) |
| `src/turbo-stream.js` | decodificador do formato de dados do site |
| `web/ofertas.html` | a tela (modelo; os dados entram no lugar de `/*__DADOS__*/null`) |
| `dados/produtos.json` | o catálogo baixado |
| `dados/eans.json`, `dados/lojas-sams.json` | códigos de barras e clubes do Sam's já buscados |
| `dados/ofertas.html` | a tela pronta, com os dados dentro |

## Aviso

Projeto independente, sem ligação com o Carrefour, o Sam's Club ou o Atacadão. Lê só as páginas públicas que
qualquer visitante vê, uma requisição por vez e com pausa; preços conferem com o site no momento
da leitura, mas valem os do site (ou do caixa) na hora da compra.

Os termos de uso do site do Carrefour proíbem programas que leiam o site de forma automatizada, e
os do Atacadão vedam o uso não autorizado do conteúdo.
Use para consulta pessoal, devagar, por sua conta e risco.
