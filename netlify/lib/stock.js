// netlify/lib/stock.js
//
// Stock de la boutique, partagé par les fonctions checkout, stock et stripe-webhook.
// Le stock vit dans Airtable, base « LC · Billetterie », table « Boutique · Stock » :
// une ligne par article (Référence, Article, Stock, Illimité).
//
// VARIABLE D'ENVIRONNEMENT À DÉFINIR DANS NETLIFY
//   AIRTABLE_TOKEN_BOUTIQUE   jeton d'accès personnel Airtable avec les droits
//                             data.records:read et data.records:write sur la base « LC · Billetterie »

const catalogue = require('../../assets/boutique-catalogue.json');

const BASE_ID = 'apphhe1sLf4iZE6gf';
const TABLE_STOCK = 'tblm0XRGsfGDRkSid';
const TABLE_COMMANDES = 'tbloWimSVUfJ1k3zV';

const produits = Object.fromEntries(catalogue.produits.map((p) => [p.id, p]));
const packs = Object.fromEntries(catalogue.packs.map((b) => [b.id, b]));

const jeton = () => process.env.AIRTABLE_TOKEN_BOUTIQUE || '';

// "tshirt-{0}" + ["L"] → "tshirt-L"
function reference(modele, choix) {
  return String(modele).replace(/\{(\d+)\}/g, (_, i) => (Array.isArray(choix) && choix[i]) || '');
}

// Ce qu'un panier retire du stock : { "tshirt-M": 1, "chaussettes": 2, ... }
function besoins(lignes) {
  const out = {};
  const ajoute = (ref, n) => { out[ref] = (out[ref] || 0) + n; };
  for (const l of lignes || []) {
    const qte = Math.max(1, Math.min(20, parseInt(l.qte, 10) || 0));
    if (packs[l.id]) {
      for (const c of packs[l.id].contenu) {
        const modele = c.stock || (produits[c.id] && produits[c.id].stock) || c.id;
        ajoute(reference(modele, l.choix), c.qte * qte);
      }
    } else if (produits[l.id]) {
      ajoute(reference(produits[l.id].stock || l.id, l.choix), qte);
    }
  }
  return out;
}

async function airtable(chemin, options = {}) {
  const res = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${chemin}`, {
    ...options,
    headers: { Authorization: `Bearer ${jeton()}`, 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Airtable ${res.status} ${JSON.stringify(data).slice(0, 200)}`);
  return data;
}

// { ref: { id, article, stock, illimite } }
async function lireStock() {
  const out = {};
  let offset;
  do {
    const q = new URLSearchParams({ pageSize: '100' });
    if (offset) q.set('offset', offset);
    const data = await airtable(`${TABLE_STOCK}?${q}`);
    for (const r of data.records || []) {
      const f = r.fields || {};
      const ref = (f['Référence'] || '').trim();
      if (!ref) continue;
      out[ref] = { id: r.id, article: f['Article'] || ref, stock: Number(f['Stock']) || 0, illimite: !!f['Illimité'] };
    }
    offset = data.offset;
  } while (offset);
  return out;
}

// Premier article manquant, ou null si tout est disponible
function manque(besoin, stock) {
  for (const [ref, n] of Object.entries(besoin)) {
    const s = stock[ref];
    if (!s || s.illimite) continue; // article absent de la table : on ne bloque pas la vente
    if (s.stock < n) return { ref, article: s.article, restant: Math.max(0, s.stock), demande: n };
  }
  return null;
}

// Retire les quantités vendues (jamais sous zéro). Relit le stock juste avant pour limiter les écarts.
async function decompter(besoin) {
  const stock = await lireStock();
  const maj = [];
  for (const [ref, n] of Object.entries(besoin)) {
    const s = stock[ref];
    if (!s || s.illimite) continue;
    maj.push({ id: s.id, fields: { Stock: Math.max(0, s.stock - n) } });
  }
  for (let i = 0; i < maj.length; i += 10) {
    await airtable(TABLE_STOCK, { method: 'PATCH', body: JSON.stringify({ records: maj.slice(i, i + 10) }) });
  }
  return maj.length;
}

module.exports = { BASE_ID, TABLE_STOCK, TABLE_COMMANDES, jeton, besoins, lireStock, manque, decompter, airtable, reference };
