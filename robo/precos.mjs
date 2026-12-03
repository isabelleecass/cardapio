// Robô semanal: busca preços reais e grava ../precos.json
// Uso: node robo/precos.mjs   (rodado toda semana pelo GitHub Actions)
import { writeFile, readFile } from 'node:fs/promises';
import { ITENS, EXCLUI_GERAL } from './itens.mjs';

const SAV = 'https://www.savegnago.com.br';
const LOJA = 'savegnagoiocampinas44';   // Savegnago loja 44 (Campinas)
const ESPERA = 800;                      // ms entre consultas, para não sobrecarregar o site
const sleep = ms => new Promise(r => setTimeout(r, ms));
const UA = { 'User-Agent': 'cardapio-da-semana/1.0 (uso pessoal, consulta semanal de precos)' };

// estimativas do app, para descartar resultados absurdos
const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const EST = {};
for (const m of html.matchAll(/\['(\w+)','[^']+','(kg|un|maço)',([\d.]+),'#/g)) EST[m[1]] = +m[3];

// peso (kg) escrito no nome: "800g", "1,5kg", "1.5 Kg", "2Kg"
function pesoNome(n) {
  const m = n.match(/(\d+(?:[.,]\d+)?)\s*(kg|g|gr)\b/i);
  if (!m) return null;
  const v = parseFloat(m[1].replace(',', '.'));
  return /^k/i.test(m[2]) ? v : v / 1000;
}
const qtdNome = n => { const m = n.match(/(?:com|c\/)\s*(\d+)|(\d+)\s*(?:un|unid|ovos)\b/i); return m ? +(m[1] || m[2]) : null; };

// converte o preço do site para a unidade do app.
// v = preço da embalagem na loja; um = peso da embalagem em kg quando o produto é vendido por kg
function normaliza(it, nome, mu, v, um) {
  if (mu === 'kg') {                                  // vendido por peso
    const porKg = v / (um || 1);
    if (it.u === 'kg') return porKg;
    if (it.kgUn) return porKg * it.kgUn;              // ex.: manga, repolho, abacaxi "unidade"
    return null;
  }
  if (it.kgUn) return null;
  if (it.u === 'kg') { const kg = pesoNome(nome); return kg ? v / kg : null; }
  if (/^ovos?\b/i.test(nome)) { const q = qtdNome(nome); return q ? v / q : null; }
  return v;                                           // maço/unidade/bandeja: preço da embalagem
}

async function buscar(termo) {
  const r = await fetch(`${SAV}/api/catalog_system/pub/products/search?ft=${encodeURIComponent(termo)}&_from=0&_to=19`, { headers: UA });
  if (!r.ok && r.status !== 206) throw new Error(`busca ${termo}: HTTP ${r.status}`);
  return r.json();
}

// preço e disponibilidade na loja 44 (simulação de carrinho, sem login)
async function simular(skus) {
  const r = await fetch(`${SAV}/api/checkout/pub/orderForms/simulation?sc=1`, {
    method: 'POST', headers: { ...UA, 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: skus.map(id => ({ id, quantity: 1, seller: LOJA })), country: 'BRA' })
  });
  if (!r.ok) throw new Error(`simulação: HTTP ${r.status}`);
  const d = await r.json(); const out = {};
  for (const i of d.items || []) if (i.availability === 'available' && i.sellingPrice > 0) out[i.id] = { v: i.sellingPrice / 100, um: i.unitMultiplier };
  return out;
}

async function savegnago() {
  const cand = {};                       // chave -> [{sku,nome,mu}]
  for (const [k, it] of Object.entries(ITENS)) {
    try {
      const ps = await buscar(it.t);
      cand[k] = ps.map(p => ({ sku: p.items[0].itemId, nome: p.productName.trim(), mu: p.items[0].measurementUnit }))
        .filter(c => it.re.test(c.nome) && !(it.ex && it.ex.test(c.nome)) && !EXCLUI_GERAL.test(c.nome));
    } catch (e) { console.warn('!', k, e.message); cand[k] = []; }
    await sleep(ESPERA);
  }
  const skus = [...new Set(Object.values(cand).flat().map(c => c.sku))];
  const preco = {};
  for (let i = 0; i < skus.length; i += 50) { Object.assign(preco, await simular(skus.slice(i, i + 50))); await sleep(ESPERA); }

  const res = {};
  for (const [k, cs] of Object.entries(cand)) {
    const ok = cs.filter(c => preco[c.sku] != null)
      .map(c => ({ ...c, v: normaliza(ITENS[k], c.nome, c.mu, preco[c.sku].v, preco[c.sku].um) }))
      .filter(c => c.v && (!EST[k] || (c.v > EST[k] * 0.3 && c.v < EST[k] * 3)))   // descarta conversões absurdas
      .sort((a, b) => a.v - b.v);
    if (ok.length) res[k] = { p: Math.round(ok[0].v * 100) / 100, n: ok[0].nome };
    console.log(k.padEnd(13), ok.length ? `R$ ${res[k].p.toFixed(2)}  ← ${res[k].n}` : '— sem produto válido (usa estimativa)');
  }
  return res;
}

const sav = await savegnago();
const saida = {
  atualizado: new Date().toISOString(),
  sav: { loja: 'Loja 44 · Campinas', itens: sav },
  dom: { loja: 'CEP 13010-201', itens: {} }   // Dom Olívio: ainda sem coleta automática
};
const n = Object.keys(sav).length;
if (n < 10) { console.error(`Só ${n} itens encontrados — provavelmente o site mudou. Mantendo o arquivo anterior.`); process.exit(1); }
await writeFile(new URL('../precos.json', import.meta.url), JSON.stringify(saida, null, 1) + '\n');
console.log(`\nSavegnago: ${n} de ${Object.keys(ITENS).length} itens com preço real.`);
