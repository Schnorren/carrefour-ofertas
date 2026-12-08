// Decodifica o formato "turbo-stream" que o React Router usa para mandar os
// dados das páginas do mercado.carrefour.com.br.
//
// O formato é um array achatado: o item 0 é a raiz; objetos vêm como
// {"_<índice da chave>": <índice do valor>}; arrays são listas de índices;
// números negativos são valores especiais (null, undefined, NaN...).

const ESPECIAIS = {
  [-1]: undefined, // buraco em array
  [-2]: NaN,
  [-3]: -Infinity,
  [-4]: -0,
  [-5]: null,
  [-6]: Infinity,
  [-7]: undefined,
};

export function decodificar(achatado) {
  const memo = new Map();

  function valor(i) {
    if (typeof i === 'number' && i < 0) return ESPECIAIS[i];
    if (memo.has(i)) return memo.get(i);
    const v = achatado[i];

    if (Array.isArray(v)) {
      // Tipos marcados: ["D", data], ["P", id da promessa], etc.
      if (v.length && typeof v[0] === 'string') {
        if (v[0] === 'D') return new Date(v[1]).toISOString();
        if (v[0] === 'P') return { $promessa: v[1] };
        return v.slice(1);
      }
      const lista = [];
      memo.set(i, lista);
      for (const j of v) lista.push(valor(j));
      return lista;
    }

    if (v && typeof v === 'object') {
      const obj = {};
      memo.set(i, obj);
      for (const [k, j] of Object.entries(v)) {
        const chave = k.startsWith('_') ? achatado[Number(k.slice(1))] : k;
        obj[chave] = valor(j);
      }
      return obj;
    }

    return v;
  }

  return valor(0);
}

/** Decodifica o corpo de uma resposta `.data` (primeira linha é a raiz). */
export function decodificarResposta(texto) {
  const primeira = texto.split('\n').find((l) => l.trim());
  if (!primeira) throw new Error('Resposta vazia');
  return decodificar(JSON.parse(primeira));
}
