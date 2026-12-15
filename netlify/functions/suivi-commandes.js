// netlify/functions/suivi-commandes.js
//
// Fonction planifiée (toutes les 10 minutes, voir netlify.toml). Elle lit « Boutique · Commandes » et envoie :
//   - l'email « commande expédiée » quand le statut est « Expédiée »
//       Colissimo : seulement une fois le champ « N° de suivi » rempli (mettre « non » pour envoyer sans numéro)
//       Courrier  : dès le passage au statut
//   - l'email « prête au retrait » quand le statut est « Prête au retrait »
//   - l'email de confirmation des commandes de moins de 2 jours pour lesquelles il n'est pas parti
// Chaque email part une seule fois : la case « Email de suivi » (ou « Email de confirmation ») est cochée.
// Pour renvoyer un email, décocher la case.
//
// VARIABLES D'ENVIRONNEMENT : AIRTABLE_TOKEN_BOUTIQUE, BREVO_API_KEY (voir netlify/lib/stock.js et email.js)

const stock = require('../lib/stock');
const email = require('../lib/email');

const SUIVI = `AND({Email}!='', NOT({Email de suivi}), OR({Statut}='Expédiée', {Statut}='Prête au retrait'))`;
const CONFIRMATION = `AND({Email}!='', NOT({Email de confirmation}), {Statut}='À préparer', IS_AFTER({Date}, DATEADD(NOW(), -2, 'days')))`;

async function commandes(formule) {
  const q = new URLSearchParams({ pageSize: '20', maxRecords: '20', filterByFormula: formule });
  const data = await stock.airtable(`${stock.TABLE_COMMANDES}?${q}`);
  return data.records || [];
}
const cocher = (id, champ, valeur) => stock.airtable(stock.TABLE_COMMANDES, { method: 'PATCH', body: JSON.stringify({ records: [{ id, fields: { [champ]: valeur } }] }) });

// On coche avant d'envoyer (jamais deux fois le même email), on décoche si l'envoi échoue (nouvel essai au passage suivant).
async function traiter(r, type, champ) {
  await cocher(r.id, champ, true);
  try {
    await email.envoyer(type, r.fields);
    return true;
  } catch (e) {
    console.error(`${type} ${r.fields.Commande || r.id}`, e.message);
    await cocher(r.id, champ, false).catch(() => {});
    return false;
  }
}

exports.handler = async () => {
  if (!stock.jeton() || !process.env.BREVO_API_KEY) { console.error('Configuration manquante (AIRTABLE_TOKEN_BOUTIQUE ou BREVO_API_KEY)'); return { statusCode: 200, body: 'Configuration manquante' }; }
  const bilan = { confirmation: 0, expedition: 0, retrait: 0, attente: 0, echec: 0 };
  try {
    for (const r of await commandes(CONFIRMATION)) {
      if (await traiter(r, 'confirmation', 'Email de confirmation')) bilan.confirmation += 1; else bilan.echec += 1;
    }
    for (const r of await commandes(SUIVI)) {
      const f = r.fields;
      const type = f.Statut === 'Prête au retrait' ? 'retrait' : 'expedition';
      // Colissimo : on attend le numéro de suivi avant de prévenir la cliente
      if (type === 'expedition' && f.Livraison === 'Colissimo' && !String(f['N° de suivi'] || '').trim()) { bilan.attente += 1; continue; }
      if (await traiter(r, type, 'Email de suivi')) bilan[type] += 1; else bilan.echec += 1;
    }
  } catch (e) {
    console.error('suivi-commandes', e.message);
    return { statusCode: 200, body: 'Erreur, nouvel essai dans 10 minutes' };
  }
  console.log('suivi-commandes', JSON.stringify(bilan));
  return { statusCode: 200, body: JSON.stringify(bilan) };
};
