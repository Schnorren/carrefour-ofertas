# Ofertas do Mercado Carrefour

Varre o catálogo inteiro do [mercado.carrefour.com.br](https://mercado.carrefour.com.br/) em uma ou
mais lojas (ou CEPs) e abre uma tela onde dá para filtrar, ordenar e comparar os preços entre as
lojas, o que o site não faz direito.

## Uso

```bash
npm start               # abre a tela em http://localhost:3210
```

Na tela, o botão **Lojas…** lista as lojas de retirada do site em RS e SC. Marque as que quer e
clique em **Carregar**: as lojas novas são lidas (~7 min cada, mais ~7 min da comparação sem CEP),
as já carregadas ficam como estão e as desmarcadas saem da tela. O andamento aparece ali mesmo;
dá para fechar a janela e seguir usando a tela, parar e continuar depois. Marque "Ler de novo as
lojas já carregadas" para atualizar os preços delas.

As UFs listadas e as lojas da última escolha ficam em `config.json`:

```json
{
  "ufs": ["RS", "SC"],
  "lojas": ["Hiper Partenon", "Hiper Passo d Areia", "Hiper Cristal", "Hiper Viamão"],
  "ceps": []
}
```

Sem a tela, pelo terminal:

```bash
npm run varrer          # lê as lojas de config.json
npm run abrir           # abre dados/ofertas.html direto do disco (sem o botão de carregar lojas)
```

Outras opções da varredura:

```bash
npm run varrer -- --listar-lojas "porto alegre"   # nomes das lojas de retirada de uma cidade
npm run varrer -- --lojas "Hiper Partenon,Hiper Cristal"   # outras lojas, sem mexer no config.json
npm run varrer -- --cep 90670001,01310100         # CEPs de entrega em vez de lojas
npm run varrer -- --lojas "Hiper Canoas" --manter hiper-cristal   # lê uma e mantém outra já carregada
npm run varrer -- --pausa 2500          # mais devagar (ms entre requisições; padrão 1200)
npm run varrer -- --continuar           # retoma uma varredura que parou no meio
npm run varrer -- --departamento bebidas  # só um departamento (para testar)
npm run varrer -- --sem-comparar        # não busca o preço sem CEP (leva metade do tempo)
npm run regerar                          # refaz a tela com os dados já baixados
```

Não precisa instalar nada além do Node 22 ou mais novo: sem dependências.

## O que a tela faz

- **Lojas**: marque quais lojas entram (nenhuma = todas). Cada produto aparece uma vez, com o menor
  preço entre as marcadas, e o card mostra o preço em cada loja. O tipo de oferta **mais barato que
  nas outras lojas** pega o produto cuja loja está abaixo da mais barata entre as outras (ex.: chá a
  R$ 0,98 no Cristal e R$ 4,39 nas outras três).
- **Tipo de oferta**, combináveis com "qualquer um" (OU) ou "todos" (E):
  desconto no preço · Leve X Pague Y · Xª unidade com % off · mais barato a partir de N unidades ·
  Leve N por R$ · % off no cartão Carrefour · Compre junto · **mais barato no seu CEP**. Dá também para escolher uma regra exata ("Leve 4 Pague 2").
- **Nível de desconto no preço** (ex.: só descontos ≥ 30%), que vale só para essa condição; e um
  **desconto total mínimo** geral, que soma a promoção de quantidade.
  O desconto total calcula o desconto por unidade: Leve 4 Pague 2 = 50%; preço de R$ 3,99 que cai para
  R$ 3,19 a partir de 12 unidades = 20%; e soma com o desconto do preço quando há os dois.
- **Mais barato no seu CEP**: produtos cujo preço no seu CEP é menor que o do site sem CEP
  (ex.: Drink Beats Senses lata, R$ 1,95 no CEP 90670-001 e R$ 4,99 sem CEP = −60,9%). O site não
  marca isso como desconto (no CEP o "de" e o "por" são iguais), então a varredura busca o preço sem
  CEP numa segunda passada. Tem nível mínimo próprio (ex.: só ≥ 30%), atalho e ordenação. No desconto
  total, a base passa a ser o maior entre o "de" do CEP e o preço sem CEP.
- **Tipo de produto**: departamento › categoria › subcategoria, e marca.
- **Preço** mínimo e máximo, só com estoque, só vendido pelo Carrefour.
- **Ordenação em dois níveis** (ex.: tipo de produto, depois maior desconto). Na tabela, clicar no
  cabeçalho ordena.
- **Filtros salvos** com nome (ficam no navegador) e **atalhos** prontos.
- O filtro atual fica no endereço da página: dá para guardar nos favoritos.
- **Baixar CSV** do que está filtrado (abre no Excel).

## Como funciona

- A loja é escolhida como no seletor "retire na loja" do site: a lista vem de
  `/action/stores-from-pickups` e a escolha vai para `/action/set-regionalization` (o mesmo
  formulário do CEP). O site devolve a região, e todas as páginas seguintes vêm com o preço e o
  estoque daquela loja. Cada loja é lida numa sessão própria; duas que caiam na mesma região são
  lidas uma vez só.
- As listagens são lidas em ordem de nome (`sort=name_asc`): na ordem padrão a paginação muda
  entre uma página e outra, e produtos se repetem enquanto outros somem.
- Produto esgotado numa loja some da listagem dela; no card aparece "não vende".
- Os produtos vêm das páginas públicas de categoria, no formato `.data` que o próprio site carrega
  ao navegar (React Router, codificado em "turbo-stream" — ver `src/turbo-stream.js`).
- A lista de categorias vem do `sitemap.xml` público.
- Depois das lojas, uma sessão sem CEP relê as listagens dos departamentos que tiveram
  produtos e guarda só o preço (`precoSemCep`) de quem existe no CEP. Produtos que só aparecem na
  região ficam sem comparação. A diferença vale para os dois lados: há produtos mais caros no CEP,
  e esses não contam como desconto.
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
| `src/carrefour.js` | cliente do site (CEP, listagens, árvore de categorias, pausas) |
| `src/normalizar.js` | produto do site → registro simples; lê os selos de promoção (o cálculo vai embutido na tela) |
| `src/formato.js` | monta `produtos.json`: catálogo uma vez, preço por loja; converte o formato antigo |
| `config.json` | lojas e CEPs padrão da varredura |
| `src/turbo-stream.js` | decodificador do formato de dados do site |
| `web/ofertas.html` | a tela (modelo; os dados entram no lugar de `/*__DADOS__*/null`) |
| `dados/produtos.json` | o catálogo baixado |
| `dados/ofertas.html` | a tela pronta, com os dados dentro |

Preços e promoções mudam o tempo todo: rode `npm run varrer` de novo antes de ir às compras.
