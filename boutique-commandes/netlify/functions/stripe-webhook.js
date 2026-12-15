// netlify/functions/stripe-webhook.js
//
// Endpoint : POST /api/stripe-webhook  (alias de /.netlify/functions/stripe-webhook)
// Appelé par Stripe après chaque paiement de la boutique (événement checkout.session.completed).
// 1. Vérifie que l'appel vient bien de Stripe (signature).
// 2. Ignore tout ce qui ne vient pas de la boutique (billetterie, liens de paiement…).
// 3. Crée la commande dans Airtable (« Boutique · Commandes »), une seule fois même si Stripe rejoue l'appel.
// 4. Baisse le stock (« Boutique · Stock »).
// 5. Envoie l'email de confirmation à la cliente (Brevo, voir netlify/lib/email.js).
//    S'il ne part pas, la fonction suivi-commandes réessaie toutes les 10 minutes.
//
// VARIABLES D'ENVIRONNEMENT À DÉFINIR DANS NETLIFY
//   STRIPE_WEBHOOK_SECRET     whsec_… donné par Stripe à la création du webhook
//   STRIPE_SECRET_KEY         déjà présent (lecture du détail de la commande)
//   AIRTABLE_TOKEN_BOUTIQUE   voir netlify/lib/stock.js
//   BREVO_API_KEY             déjà présent (envoi de l'email de confirmation)

const crypto = require('crypto');
const stock = require('../lib/stock');
const email = require('../lib/email');

const LIVRAISONS = { colissimo: 'Colissimo', courrier: 'Courrier', retrait: 'Retrait Kaskad République' };

function signatureValide(corps, entete, secret) {
  if (!entete || !secret) return false;
  const parts = Object.fromEntries(entete.split(',').map((p) => p.split('=')).filter((p) => p.length === 2).map(([k, v]) => [k.trim(), v]));
  const t = Number(parts.t);
  if (!t || Math.abs(Date.now() / 1000 - t) > 600) return false;
  const attendu = crypto.createHmac('sha256', secret).update(`${t}.${corps}`, 'utf8').digest('hex');
  return entete.split(',').some((p) => {
    const [k, v] = p.split('=');
    if (k.trim() !== 'v1' || !v || v.length !== attendu.length) return false;
    return crypto.timingSafeEqual(Buffer.from(v), Buffer.from(attendu));
  });
}

async function lignesStripe(sessionId) {
  const url = `https://api.stripe.com/v1/checkout/sessions/${sessionId}/line_items?limit=50&expand[]=data.price.product`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}` } });
  if (!res.ok) throw new Error(`Stripe line_items ${res.status}`);
  const data = await res.json();
  return (data.data || []).map((li) => {
    const prod = li.price && typeof li.price.product === 'object' ? li.price.product : {};
    const choix = prod.metadata && prod.metadata.choix ? `\n   ${prod.metadata.choix.split(' | ').join('\n   ')}` : '';
    return `${li.quantity} × ${prod.name || li.description}${choix}`;
  }).join('\n');
}

function adresse(session) {
  const s = (session.collected_information && session.collected_information.shipping_details) || session.shipping_details;
  if (!s || !s.address) return '';
  const a = s.address;
  return [s.name, a.line1, a.line2, `${a.postal_code || ''} ${a.city || ''}`.trim(), a.country === 'FR' ? 'France' : a.country].filter(Boolean).join('\n');
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Méthode non autorisée' };
  const corps = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : event.body || '';
  const entete = event.headers['stripe-signature'] || event.headers['Stripe-Signature'];
  if (!signatureValide(corps, entete, process.env.STRIPE_WEBHOOK_SECRET)) return { statusCode: 400, body: 'Signature invalide' };

  let evt;
  try { evt = JSON.parse(corps); } catch (e) { return { statusCode: 400, body: 'Corps illisible' }; }
  if (evt.type !== 'checkout.session.completed') return { statusCode: 200, body: 'Ignoré' };
  const session = evt.data && evt.data.object;
  if (!session || !session.metadata || session.metadata.source !== 'boutique-libertecherie') return { statusCode: 200, body: 'Pas une commande boutique' };
  if (session.payment_status !== 'paid') return { statusCode: 200, body: 'Pas encore payée' };
  if (!stock.jeton()) { console.error('AIRTABLE_TOKEN_BOUTIQUE manquant'); return { statusCode: 500, body: 'Configuration manquante' }; }

  try {
    // Déjà enregistrée ? (Stripe rejoue parfois le même événement)
    const q = new URLSearchParams({ maxRecords: '1', filterByFormula: `{Stripe Session ID}='${session.id.replace(/'/g, '')}'` });
    const deja = await stock.airtable(`${stock.TABLE_COMMANDES}?${q}`);
    if (deja.records && deja.records.length) return { statusCode: 200, body: 'Déjà enregistrée' };

    let contenu = '';
    try { contenu = await lignesStripe(session.id); } catch (e) { console.error(e.message); contenu = '(détail à voir dans Stripe)'; }
    const cliente = (session.customer_details || {});
    const champs = {
      Commande: session.id.slice(-8).toUpperCase(),
      Date: new Date((evt.created || session.created || Date.now() / 1000) * 1000).toISOString(),
      Statut: 'À préparer',
      Cliente: cliente.name || '',
      Email: cliente.email || undefined,
      'Téléphone': cliente.phone || undefined,
      Contenu: contenu,
      Livraison: LIVRAISONS[session.metadata.livraison] || 'Colissimo',
      Adresse: adresse(session),
      'Total payé': (session.amount_total || 0) / 100,
      'Stripe Session ID': session.id,
      // cochée d'avance : la fonction suivi-commandes ne doit pas envoyer l'email en même temps que nous
      'Email de confirmation': !!cliente.email,
    };
    const cree = await stock.airtable(stock.TABLE_COMMANDES, { method: 'POST', body: JSON.stringify({ typecast: true, records: [{ fields: champs }] }) });
    const id = cree.records && cree.records[0] && cree.records[0].id;
    const corriger = (fields) => (id ? stock.airtable(stock.TABLE_COMMANDES, { method: 'PATCH', body: JSON.stringify({ records: [{ id, fields }] }) }).catch((e) => console.error('correction', e.message)) : null);

    // Décompte du stock, d'après ce que le site a envoyé à Stripe au moment du paiement
    const besoin = {};
    for (const part of (session.metadata.stock || '').split(',')) {
      const [ref, n] = part.split(':');
      if (ref && Number(n) > 0) besoin[ref] = Number(n);
    }
    try {
      await stock.decompter(besoin);
    } catch (e) {
      console.error('décompte', e.message);
      await corriger({ Notes: `Stock non décompté automatiquement, à corriger à la main : ${session.metadata.stock}` });
    }

    // Email de confirmation. En cas d'échec on décoche la case : suivi-commandes réessaiera.
    if (cliente.email) {
      try {
        await email.envoyer('confirmation', champs);
      } catch (e) {
        console.error('email confirmation', e.message);
        await corriger({ 'Email de confirmation': false });
      }
    }
    return { statusCode: 200, body: 'OK' };
  } catch (e) {
    console.error('webhook', e.message);
    return { statusCode: 500, body: 'Erreur, Stripe réessaiera' };
  }
};
