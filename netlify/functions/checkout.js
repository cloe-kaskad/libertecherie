// netlify/functions/checkout.js
//
// Endpoint : POST /api/checkout  (alias de /.netlify/functions/checkout)
// Reçoit le panier de la page Boutique, recalcule TOUS les prix côté serveur à partir de
// assets/boutique-catalogue.json (on ne fait jamais confiance aux prix envoyés par le navigateur),
// puis crée une session Stripe Checkout et renvoie son URL.
//
// ────────────────────────────────────────────────────────────────────────
// VARIABLE D'ENVIRONNEMENT À DÉFINIR DANS NETLIFY (compte Stripe d'Itada Studio)
//   STRIPE_SECRET_KEY   sk_test_… pour tester, sk_live_… pour vendre
//   SITE_URL            optionnel, défaut https://libertecherie.paris
//   AIRTABLE_TOKEN_BOUTIQUE   voir netlify/lib/stock.js (vérification du stock avant paiement)
// ────────────────────────────────────────────────────────────────────────

const catalogue = require('../../assets/boutique-catalogue.json');
const stock = require('../lib/stock');

const produits = Object.fromEntries(catalogue.produits.map((p) => [p.id, p]));
const packs = Object.fromEntries(catalogue.packs.map((b) => [b.id, b]));

// Même règle que la page : Noël jusqu'au 25 décembre inclus. Les packs "saison": "noel" ne se vendent plus après.
const FIN_NOEL = '2026-12-26T00:00:00+01:00';
const saison = () => (new Date() < new Date(FIN_NOEL) ? 'noel' : 'hors');

const headers = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};

function reponse(statusCode, data) {
  return { statusCode, headers, body: JSON.stringify(data) };
}

// Stripe attend un corps "form-urlencoded" avec des clés imbriquées : a[b][0][c]=…
function aplatir(obj, prefix, out = []) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === 'object') aplatir(v, key, out);
    else out.push(`${encodeURIComponent(key)}=${encodeURIComponent(v)}`);
  }
  return out;
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return reponse(405, { error: 'Méthode non autorisée.' });

  const cle = process.env.STRIPE_SECRET_KEY;
  if (!cle) {
    return reponse(503, { error: "Le paiement en ligne ouvre très bientôt. En attendant, écrivez-nous à bonjour@libertecherie.paris et on s'occupe de votre commande." });
  }
  const site = (process.env.SITE_URL || 'https://libertecherie.paris').replace(/\/$/, '');

  let panier;
  try { panier = JSON.parse(event.body || '{}'); } catch (e) { return reponse(400, { error: 'Panier illisible.' }); }

  const lignes = Array.isArray(panier.lignes) ? panier.lignes.slice(0, 30) : [];
  const line_items = [];
  const ids = [];
  for (const l of lignes) {
    const p = produits[l.id];
    const b = packs[l.id];
    const item = p || b;
    const qte = Math.max(1, Math.min(20, parseInt(l.qte, 10) || 0));
    if (!item || !qte) continue;
    if (item.saison && item.saison !== saison()) return reponse(400, { error: `${item.nom} n'est plus disponible.` });

    // Chaque choix (taille, modèle) doit être l'une des valeurs du catalogue.
    const voulus = item.choix || [];
    const recus = Array.isArray(l.choix) ? l.choix : [];
    const choisis = [];
    for (let i = 0; i < voulus.length; i++) {
      if (!voulus[i].valeurs.includes(recus[i])) return reponse(400, { error: `Il manque un choix pour ${item.nom} : ${voulus[i].nom.toLowerCase()}.` });
      choisis.push(`${voulus[i].nom} : ${recus[i]}`);
    }
    const contenu = b ? b.contenu.map((c) => `${c.qte} × ${produits[c.id].nom}`).join(', ') : '';
    const description = [contenu, choisis.join(' · ')].filter(Boolean).join('. ') || p.court;

    ids.push(item.id);
    line_items.push({
      quantity: qte,
      price_data: {
        currency: 'eur',
        unit_amount: item.prix,
        product_data: {
          name: item.nom,
          description: description.slice(0, 480),
          images: { 0: `${site}/assets/img/boutique/${item.visuel || item.photos[0]}.jpg` },
          metadata: { id: item.id, choix: choisis.join(' | ').slice(0, 480) },
        },
      },
    });
  }
  if (!line_items.length) return reponse(400, { error: 'Votre panier est vide.' });

  // Stock : on revérifie juste avant le paiement (quelqu'un a pu acheter la dernière pièce entre-temps).
  const besoin = stock.besoins(lignes);
  if (stock.jeton()) {
    try {
      const m = stock.manque(besoin, await stock.lireStock());
      if (m) {
        const msg = m.restant === 0
          ? `« ${m.article} » vient d'être épuisé. Retirez-le du panier pour continuer.`
          : `Il ne reste que ${m.restant} « ${m.article} ». Ajustez la quantité pour continuer.`;
        return reponse(409, { error: msg, stock: { ref: m.ref, restant: m.restant } });
      }
    } catch (e) {
      console.error('stock', e.message); // Airtable indisponible : on laisse passer, le décompte se fera après paiement
    }
  }

  // Envoi : France uniquement. Tarif courrier si le panier ne contient que des cartes postales, sinon Colissimo.
  const retrait = panier.livraison === 'retrait';
  const courrier = catalogue.livraison.courrier;
  const leger = ids.every((id) => courrier.seulementPour.includes(id));
  const liv = retrait ? catalogue.livraison.retrait : leger ? courrier : catalogue.livraison.colissimo;

  const session = {
    mode: 'payment',
    locale: 'fr',
    success_url: `${site}/boutique?commande=merci&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${site}/boutique?commande=annulee`,
    line_items: Object.fromEntries(line_items.map((li, i) => [i, li])),
    shipping_options: {
      0: {
        shipping_rate_data: {
          type: 'fixed_amount',
          display_name: liv.nom,
          fixed_amount: { amount: liv.prix, currency: 'eur' },
        },
      },
    },
    phone_number_collection: { enabled: 'true' },
    metadata: { stock: Object.entries(besoin).map(([r, n]) => `${r}:${n}`).join(',').slice(0, 490), livraison: retrait ? 'retrait' : leger ? 'courrier' : 'colissimo', source: 'boutique-libertecherie' },
    payment_intent_data: { description: 'Boutique Liberté, Chérie !' },
  };
  if (!retrait) session.shipping_address_collection = { allowed_countries: { 0: 'FR' } };
  else session.custom_text = { submit: { message: 'Retrait à Kaskad République, 5 rue Bouchardon, Paris 10e. On vous écrit quand votre commande est prête.' } };

  try {
    const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cle}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: aplatir(session).join('&'),
    });
    const data = await res.json();
    if (!res.ok) {
      console.error('Stripe', res.status, data && data.error && data.error.message);
      return reponse(502, { error: "Le paiement ne répond pas pour l'instant. Réessayez dans un moment." });
    }
    return reponse(200, { url: data.url });
  } catch (err) {
    console.error('checkout failed', err);
    return reponse(500, { error: "Le paiement ne répond pas pour l'instant. Réessayez dans un moment." });
  }
};
