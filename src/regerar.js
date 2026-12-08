#!/usr/bin/env node
// Refaz dados/ofertas.html a partir de dados/produtos.json, sem varrer de novo.
// As promoções são calculadas na própria tela com o código de
// src/normalizar.js, então mudanças nele ou em web/ofertas.html valem
// depois de rodar isto. Converte arquivos antigos (de um CEP só).
import { readFile, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gerarPagina } from './gerar-pagina.js';
import { converterAntigo } from './formato.js';

const DADOS = join(dirname(fileURLToPath(import.meta.url)), '..', 'dados');
const dados = converterAntigo(JSON.parse(await readFile(join(DADOS, 'produtos.json'), 'utf8')));
await writeFile(join(DADOS, 'produtos.json'), JSON.stringify(dados));
await writeFile(join(DADOS, 'ofertas.html'), await gerarPagina(dados));
console.log(`dados/ofertas.html refeito com ${dados.total} produtos em ${dados.locais.length} local(is).`);
