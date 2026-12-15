// netlify/functions/stock.js
//
// Endpoint : GET /api/stock  (alias de /.netlify/functions/stock)
// Renvoie le stock disponible par référence, pour que la page Boutique affiche
// « Plus que 3 » ou « Épuisé ». Une référence à null est illimitée.
// Aucune autre donnée Airtable ne sort.

const { jeton, lireStock } = require('../lib/stock');

exports.handler = async () => {
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=30' };
  if (!jeton()) return { statusCode: 200, headers, body: JSON.stringify({ stock: null }) };
  try {
    const stock = await lireStock();
    const out = {};
    for (const [ref, s] of Object.entries(stock)) out[ref] = s.illimite ? null : Math.max(0, s.stock);
    return { statusCode: 200, headers, body: JSON.stringify({ stock: out }) };
  } catch (e) {
    console.error('stock', e.message);
    return { statusCode: 200, headers, body: JSON.stringify({ stock: null }) };
  }
};
