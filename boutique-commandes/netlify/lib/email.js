// netlify/lib/email.js
//
// Emails de la boutique, envoyés par Brevo (emails « transactionnels ») :
//   1. confirmation   juste après le paiement
//   2. expedition     quand la commande passe au statut « Expédiée » dans Airtable
//   3. retrait        quand la commande passe au statut « Prête au retrait »
// Chaque email est construit à partir de la ligne Airtable de la commande (table « Boutique · Commandes »).
//
// VARIABLES D'ENVIRONNEMENT NETLIFY
//   BREVO_API_KEY                déjà présente (newsletter)
//   BOUTIQUE_EMAIL_EXPEDITEUR    facultatif, adresse d'envoi (défaut : cloe@libertecherie.paris).
//                                Elle doit exister dans Brevo, rubrique « Expéditeurs ».
//   BOUTIQUE_EMAIL_REPONSE       facultatif, adresse qui reçoit les réponses (défaut : bonjour@libertecherie.paris)
//   BOUTIQUE_EMAIL_COPIE         facultatif, copie cachée de chaque email (défaut : bonjour@libertecherie.paris).
//                                Mettre « non » pour ne recevoir aucune copie.

const SITE = 'https://libertecherie.paris';
const EXPEDITEUR = () => process.env.BOUTIQUE_EMAIL_EXPEDITEUR || 'cloe@libertecherie.paris';
const REPONSE = () => process.env.BOUTIQUE_EMAIL_REPONSE || 'bonjour@libertecherie.paris';
const COPIE = () => {
  const c = (process.env.BOUTIQUE_EMAIL_COPIE || 'bonjour@libertecherie.paris').trim();
  return /^non$/i.test(c) ? '' : c;
};

const C = { rouge: '#e6361d', bordeaux: '#510004', rose: '#fdf0f4', ivoire: '#faf6f1', encre: '#1a0608', doux: '#817677', trait: '#ecdcd6' };
const SERIF = "Georgia, 'Times New Roman', serif";
const SANS = "'Helvetica Neue', Helvetica, Arial, sans-serif";

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
const euros = (n) => `${(Number(n) || 0).toFixed(2).replace('.', ',').replace(/,00$/, '')} €`;
const prenom = (nom) => {
  const p = String(nom || '').trim().split(/\s+/)[0] || '';
  return p ? p.charAt(0).toUpperCase() + p.slice(1).toLowerCase() : '';
};
// Un vrai numéro de suivi : au moins 8 lettres ou chiffres. Sinon (« non », « - »…) pas de lien.
const suiviValide = (n) => /^[A-Za-z0-9]{8,}$/.test(String(n || '').replace(/\s+/g, ''));
const lienSuivi = (n) => `https://www.laposte.fr/outils/suivre-vos-envois?code=${encodeURIComponent(String(n).replace(/\s+/g, ''))}`;

// Contenu Airtable (« 1 × Pack\n   Taille : M ») → lignes HTML : article en gras, options en petit
function contenuHtml(texte) {
  return String(texte || '').split('\n').filter((l) => l.trim()).map((l) => (/^\s/.test(l)
    ? `<div style="font-size:13px;line-height:1.5;color:${C.doux};padding-left:14px;">${esc(l.trim())}</div>`
    : `<div style="font-size:15px;line-height:1.5;color:${C.bordeaux};font-weight:bold;padding-top:8px;">${esc(l.trim())}</div>`)).join('');
}

function gabarit({ apercu, surtitre, titre, intro, blocs, cta }) {
  const bouton = cta ? `<tr><td style="padding:6px 32px 8px;" align="center">
      <a href="${esc(cta.url)}" style="display:inline-block;background:${C.rouge};color:#ffffff;font-family:${SANS};font-size:15px;font-weight:bold;text-decoration:none;padding:14px 28px;border-radius:999px;">${esc(cta.texte)}</a>
    </td></tr>` : '';
  return `<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(titre)}</title></head>
<body style="margin:0;padding:0;background:${C.ivoire};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${C.ivoire};">${esc(apercu)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.ivoire};">
<tr><td align="center" style="padding:28px 12px 36px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background:#ffffff;border-radius:14px;">
    <tr><td align="center" style="padding:30px 32px 6px;">
      <a href="${SITE}/boutique"><img src="${SITE}/assets/img/logo-rouge.png" width="150" alt="Liberté, Chérie !" style="display:block;border:0;width:150px;height:auto;font-family:${SERIF};font-style:italic;font-size:24px;color:${C.rouge};"></a>
    </td></tr>
    <tr><td style="padding:22px 32px 0;font-family:${SANS};font-size:12px;letter-spacing:1.5px;text-transform:uppercase;color:${C.rouge};font-weight:bold;">${esc(surtitre)}</td></tr>
    <tr><td style="padding:6px 32px 0;font-family:${SERIF};font-style:italic;font-size:30px;line-height:1.2;color:${C.bordeaux};">${esc(titre)}</td></tr>
    <tr><td style="padding:14px 32px 8px;font-family:${SANS};font-size:16px;line-height:1.6;color:${C.encre};">${intro}</td></tr>
    ${blocs.join('\n')}
    ${bouton}
    <tr><td style="padding:22px 32px 30px;font-family:${SANS};font-size:14px;line-height:1.6;color:${C.encre};">
      Une question ? Répondez simplement à cet email, on vous lit.<br>
      <span style="font-family:${SERIF};font-style:italic;font-size:17px;color:${C.rouge};">L'équipe Liberté, Chérie !</span>
    </td></tr>
  </table>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;">
    <tr><td align="center" style="padding:18px 24px 0;font-family:${SANS};font-size:12px;line-height:1.6;color:${C.doux};">
      Vous recevez cet email parce que vous avez commandé sur <a href="${SITE}/boutique" style="color:${C.doux};">libertecherie.paris</a>.<br>
      Boutique opérée par Itada Studio. <a href="${SITE}/cgv" style="color:${C.doux};">Conditions de vente</a>
    </td></tr>
  </table>
</td></tr></table>
</body></html>`;
}

const encadre = (titre, html) => `<tr><td style="padding:10px 32px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.rose};border-radius:10px;">
    <tr><td style="padding:16px 18px;font-family:${SANS};">
      <div style="font-size:12px;letter-spacing:1.2px;text-transform:uppercase;color:${C.rouge};font-weight:bold;">${esc(titre)}</div>
      ${html}
    </td></tr>
  </table>
</td></tr>`;
const paragraphe = (html) => `<tr><td style="padding:8px 32px;font-family:${SANS};font-size:15px;line-height:1.6;color:${C.encre};">${html}</td></tr>`;
const adresseHtml = (a) => esc(a).replace(/\n/g, '<br>');
const texteBrut = (html) => html.replace(/<br\s*\/?>/g, '\n').replace(/<\/(div|p|td|tr|li)>/g, '\n').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

// f = champs Airtable de la commande
function recap(f) {
  const mode = f.Livraison || 'Colissimo';
  return encadre(`Commande n° ${f.Commande || ''}`, `${contenuHtml(f.Contenu)}
      <div style="border-top:1px solid ${C.trait};margin-top:12px;padding-top:10px;font-size:14px;line-height:1.5;color:${C.encre};">
        ${esc(mode === 'Retrait Kaskad République' ? 'Retrait à Kaskad République' : `Envoi : ${mode}`)}<br>
        <strong style="font-size:16px;color:${C.bordeaux};">Total payé : ${euros(f['Total payé'])}</strong>
      </div>`);
}

function confirmation(f) {
  const p = prenom(f.Cliente), mode = f.Livraison || 'Colissimo';
  const blocs = [recap(f)];
  if (mode === 'Retrait Kaskad République') {
    blocs.push(paragraphe(`<strong style="color:${C.bordeaux};">Et maintenant ?</strong><br>On prépare votre commande. Dès qu'elle est prête, on vous écrit pour convenir d'un moment de passage à Kaskad République, 5 rue Bouchardon, 75010 Paris.`));
  } else {
    if (f.Adresse) blocs.push(encadre('Adresse de livraison', `<div style="font-size:15px;line-height:1.55;color:${C.bordeaux};padding-top:8px;">${adresseHtml(f.Adresse)}</div>`));
    blocs.push(paragraphe(mode === 'Courrier'
      ? `<strong style="color:${C.bordeaux};">Et maintenant ?</strong><br>Vos cartes partent par courrier depuis Paris. On vous écrit le jour de l'envoi.`
      : `<strong style="color:${C.bordeaux};">Et maintenant ?</strong><br>On prépare votre colis depuis Paris. Dès qu'il part, vous recevez un second email avec le numéro de suivi Colissimo.`));
    blocs.push(paragraphe(`<span style="font-size:13.5px;color:${C.doux};">Une erreur dans l'adresse ? Répondez vite à cet email, avant le départ du colis.</span>`));
  }
  return {
    etiquette: 'boutique-confirmation',
    sujet: `Merci, Chérie ! Votre commande ${f.Commande || ''} est confirmée`.replace(/\s+/g, ' '),
    html: gabarit({
      apercu: 'Votre paiement est bien passé. Voici le récapitulatif de votre commande.',
      surtitre: 'Commande confirmée',
      titre: 'Merci, Chérie !',
      intro: `${p ? `Bonjour ${esc(p)},` : 'Bonjour,'}<br>votre paiement est bien passé et votre commande est enregistrée. Voici le récapitulatif.`,
      blocs,
    }),
  };
}

function expedition(f) {
  const p = prenom(f.Cliente), courrier = f.Livraison === 'Courrier', n = String(f['N° de suivi'] || '').trim();
  const suivi = !courrier && suiviValide(n);
  const blocs = [];
  if (suivi) blocs.push(encadre('Numéro de suivi Colissimo', `<div style="font-size:19px;line-height:1.5;letter-spacing:1px;color:${C.bordeaux};font-weight:bold;padding-top:6px;">${esc(n)}</div>
      <div style="font-size:13px;line-height:1.5;color:${C.doux};">Le suivi peut mettre quelques heures à s'activer sur le site de La Poste.</div>`));
  if (f.Adresse) blocs.push(encadre('Adresse de livraison', `<div style="font-size:15px;line-height:1.55;color:${C.bordeaux};padding-top:8px;">${adresseHtml(f.Adresse)}</div>`));
  blocs.push(recap(f));
  return {
    etiquette: 'boutique-expedition',
    sujet: `Votre commande Liberté, Chérie ! est en route`,
    html: gabarit({
      apercu: courrier ? 'Vos cartes sont parties par courrier.' : 'Votre colis vient de partir de Paris.',
      surtitre: 'Commande expédiée',
      titre: 'C\'est parti !',
      intro: `${p ? `Bonjour ${esc(p)},` : 'Bonjour,'}<br>${courrier
        ? 'vos cartes viennent de partir de Paris par courrier. Comptez quelques jours selon La Poste (envoi sans numéro de suivi).'
        : 'votre colis vient de partir de Paris, en Colissimo.'}`,
      blocs,
      cta: suivi ? { url: lienSuivi(n), texte: 'Suivre mon colis' } : null,
    }),
  };
}

function retrait(f) {
  const p = prenom(f.Cliente);
  return {
    etiquette: 'boutique-retrait',
    sujet: 'Votre commande Liberté, Chérie ! vous attend',
    html: gabarit({
      apercu: 'Elle est prête à être retirée à Kaskad République.',
      surtitre: 'Commande prête',
      titre: 'Elle vous attend.',
      intro: `${p ? `Bonjour ${esc(p)},` : 'Bonjour,'}<br>votre commande est prête à être retirée.`,
      blocs: [
        encadre('Où la retirer', `<div style="font-size:15px;line-height:1.55;color:${C.bordeaux};padding-top:8px;"><strong>Kaskad République</strong><br>5 rue Bouchardon, 75010 Paris</div>`),
        paragraphe(`<strong style="color:${C.bordeaux};">Comment faire ?</strong><br>Le retrait se fait sur rendez-vous : répondez à cet email avec le jour et l'heure qui vous arrangent, on vous confirme le créneau.`),
        recap(f),
      ],
      cta: { url: 'https://www.google.com/maps/search/?api=1&query=5+rue+Bouchardon+75010+Paris', texte: 'Voir l\'itinéraire' },
    }),
  };
}

const GABARITS = { confirmation, expedition, retrait };

// Envoie l'email `type` pour la commande `f` (champs Airtable). Lève une erreur si Brevo refuse.
async function envoyer(type, f) {
  const cle = process.env.BREVO_API_KEY;
  if (!cle) throw new Error('BREVO_API_KEY manquante');
  if (!f.Email) throw new Error('Commande sans email');
  const m = GABARITS[type](f);
  const corps = {
    sender: { name: 'Liberté, Chérie !', email: EXPEDITEUR() },
    replyTo: { email: REPONSE(), name: 'Liberté, Chérie !' },
    to: [{ email: f.Email, ...(f.Cliente ? { name: f.Cliente } : {}) }],
    subject: m.sujet,
    htmlContent: m.html,
    textContent: texteBrut(m.html.split('<body')[1] || m.html),
    tags: [m.etiquette],
  };
  const copie = COPIE();
  if (copie && copie.toLowerCase() !== String(f.Email).toLowerCase()) corps.bcc = [{ email: copie }];
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': cle, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(corps),
  });
  if (!res.ok) throw new Error(`Brevo ${res.status} ${(await res.text().catch(() => '')).slice(0, 300)}`);
  return true;
}

module.exports = { envoyer, confirmation, expedition, retrait, suiviValide };
