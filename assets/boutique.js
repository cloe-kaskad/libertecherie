/* Liberté, Chérie ! : Boutique
   Catalogue : assets/boutique-catalogue.json (même fichier que la fonction de paiement).
   Panier gardé dans le navigateur (localStorage), paiement par Stripe Checkout via /api/checkout. */
(function () {
  // ---------- Couche saisonnière ----------
  // Pour retirer Noël : passer actif à false, ou laisser la date "jusquau" faire le travail.
  // Les packs marqués "saison": "noel" dans le catalogue disparaissent avec la couche.
  var SAISON = {
    noel: { actif: true, jusquau: '2026-12-26', dateLimite: '17 décembre' }
  };
  var IMG = 'assets/img/boutique/';

  var params = new URLSearchParams(location.search);
  function saisonActuelle() {
    var force = params.get('saison');
    if (force === 'noel' || force === 'hors') return force;
    var n = SAISON.noel;
    return n.actif && new Date() < new Date(n.jusquau + 'T00:00:00') ? 'noel' : 'hors';
  }
  var saison = saisonActuelle();
  function appliquerSaison(s) {
    saison = s;
    document.body.classList.toggle('saison-noel', s === 'noel');
    document.body.classList.toggle('saison-hors', s === 'hors');
    $$('.js-date-noel').forEach(function (el) { el.textContent = SAISON.noel.dateLimite; });
    if (catalogue) { renderPacks(); renderCart(); }
    $$('.js-preview button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.saison === s)); });
  }

  // ---------- Outils ----------
  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
  function euros(c) { var v = (c / 100).toFixed(2).replace('.', ','); return v.replace(/,00$/, '') + ' €'; }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (m) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]; }); }
  function photo(key) { return IMG + key + '.jpg'; }
  function track(evt, data) { try { (window.dataLayer = window.dataLayer || []).push(Object.assign({ event: evt }, data || {})); } catch (e) {} }

  var catalogue = null, produits = {}, packs = {};
  function item(id) { return produits[id] || packs[id]; }
  function packsVisibles() { return catalogue.packs.filter(function (p) { return !p.saison || p.saison === saison; }); }
  function vendable(it) { return it && (!it.saison || it.saison === saison); }
  function valeurPack(p) { return p.contenu.reduce(function (t, c) { return t + produits[c.id].prix * c.qte; }, 0); }
  function contenuTexte(p) { return p.contenu.map(function (c) { return (c.qte > 1 ? c.qte + ' ' : '') + produits[c.id].nom.toLowerCase() + (c.qte > 1 ? 's' : ''); }).join(' + '); }
  // ---------- Stock (table Airtable « Boutique · Stock », lue via /api/stock) ----------
  // STOCK = { référence: pièces | null (illimité) }. Tant qu'il n'est pas chargé, tout est considéré disponible :
  // la fonction de paiement revérifie de toute façon avant d'encaisser.
  var STOCK = null, SEUIL = 3;
  function refDe(modele, choix) { return String(modele).replace(/\{(\d+)\}/g, function (m, i) { return (choix && choix[i]) || ''; }); }
  function modeleDe(c) { return c.stock || (produits[c.id] && produits[c.id].stock) || c.id; }
  function composants(it) { return it.contenu ? it.contenu.map(function (c) { return { modele: modeleDe(c), qte: c.qte }; }) : [{ modele: it.stock || it.id, qte: 1 }]; }
  function dispo(ref) { return !STOCK || !(ref in STOCK) || STOCK[ref] === null ? Infinity : Math.max(0, STOCK[ref]); }
  function besoinsDe(lignes) {
    var out = {};
    lignes.forEach(function (l) {
      var it = item(l.id); if (!it) return;
      composants(it).forEach(function (c) { var r = refDe(c.modele, l.choix); out[r] = (out[r] || 0) + c.qte * l.qte; });
    });
    return out;
  }
  // Nombre d'unités encore vendables d'un article (toutes tailles confondues pour le t-shirt)
  function capacite(it) {
    return composants(it).reduce(function (m, c) {
      var s, idx = c.modele.match(/\{(\d+)\}/);
      if (idx) {
        var i = Number(idx[1]), vals = (it.choix && it.choix[i]) ? it.choix[i].valeurs : [];
        s = vals.reduce(function (t, v) { var ch = []; ch[i] = v; return t + dispo(refDe(c.modele, ch)); }, 0);
      } else s = dispo(c.modele);
      return Math.min(m, Math.floor(s / c.qte));
    }, Infinity);
  }
  function badgeStock(it) {
    var n = capacite(it);
    if (n === 0) return '<span class="bq-stock is-out">Épuisé</span>';
    if (n <= SEUIL) return '<span class="bq-stock">Plus que ' + n + '</span>';
    return '';
  }
  // Ce qui manquerait si on ajoutait ces lignes au panier (null si tout va bien)
  function depassement(lignesEnPlus) {
    var avant = besoinsDe(cart.lignes), apres = besoinsDe(cart.lignes.concat(lignesEnPlus));
    for (var ref in apres) {
      if (apres[ref] > dispo(ref)) return { ref: ref, restant: Math.max(0, dispo(ref) - (avant[ref] || 0)) };
    }
    return null;
  }
  function messageStock(d) {
    return d.restant > 0 ? 'Plus que ' + d.restant + ' en stock pour cet article.' : 'Tout le stock disponible est déjà dans votre panier.';
  }
  function chargerStock() {
    return fetch('/api/stock', { headers: { Accept: 'application/json' } })
      .then(function (r) { return r.json(); })
      .then(function (d) { STOCK = d && d.stock ? d.stock : null; if (catalogue) { renderPacks(); renderGrid(); renderCart(); } })
      .catch(function () {});
  }

  function choixTexte(it, choix) { return (it.choix || []).map(function (c, i) { return c.nom + ' : ' + (choix[i] || ''); }).join(' · '); }

  // ---------- Panier ----------
  var KEY = 'lc_panier_v2';
  var cart = { lignes: [], livraison: 'colissimo' };
  try { var saved = JSON.parse(localStorage.getItem(KEY)); if (saved && saved.lignes) cart = saved; } catch (e) {}
  function save() { try { localStorage.setItem(KEY, JSON.stringify(cart)); } catch (e) {} }
  function sousTotal() { return cart.lignes.reduce(function (t, l) { return t + item(l.id).prix * l.qte; }, 0); }
  function nbArticles() { return cart.lignes.reduce(function (t, l) { return t + l.qte; }, 0); }
  // Envoi : tarif courrier si le panier ne contient que des cartes postales, sinon Colissimo.
  function modeEnvoi() {
    var c = catalogue.livraison.courrier;
    var leger = cart.lignes.length > 0 && cart.lignes.every(function (l) { return c.seulementPour.indexOf(l.id) !== -1; });
    return leger ? c : catalogue.livraison.colissimo;
  }
  function fraisPort() { return cart.livraison === 'retrait' ? 0 : modeEnvoi().prix; }

  function ajouter(id, choix, qte) {
    var d = depassement([{ id: id, choix: choix || [], qte: qte }]);
    if (d) return messageStock(d);
    var cle = JSON.stringify(choix || []);
    var ligne = cart.lignes.filter(function (l) { return l.id === id && JSON.stringify(l.choix || []) === cle; })[0];
    if (ligne) ligne.qte = Math.min(20, ligne.qte + qte);
    else cart.lignes.push({ id: id, choix: choix || [], qte: qte });
    save(); renderCart();
    var c = $('.js-cart-count'); c.classList.remove('bump'); void c.offsetWidth; c.classList.add('bump');
    var it = item(id);
    toast((qte > 1 ? qte + ' × ' : '') + it.nom + (qte > 1 ? ' dans votre panier' : ' est dans votre panier'));
    track('boutique_ajout', { produit: id, quantite: qte });
    renderPacks(); renderGrid();
    return null;
  }

  var toastTimer;
  function toast(msg) {
    var t = $('.js-toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.classList.remove('show'); }, 2400);
  }

  // ---------- Rendu : packs ----------
  function renderPacks() {
    var liste = packsVisibles();
    $$('.js-si-packs').forEach(function (el) { el.hidden = liste.length === 0; });
    $('.js-boxes').innerHTML = liste.map(function (b) {
      var valeur = valeurPack(b), out = capacite(b) === 0;
      return '<article class="bq-box' + (out ? ' is-out' : '') + '">' +
        '<button type="button" class="bq-box-visual js-open-fiche" data-id="' + b.id + '" aria-label="Voir le détail : ' + esc(b.nom) + '">' + badgeStock(b) +
          '<img src="' + photo(b.visuel) + '" alt="' + esc(b.nom) + ' : ' + esc(contenuTexte(b)) + '" loading="lazy"></button>' +
        '<div class="bq-box-body">' +
          '<h3 class="bq-box-name">' + esc(b.nom) + '</h3>' +
          '<p class="bq-box-accroche">' + esc(b.accroche) + '</p>' +
          '<ul class="bq-box-list" aria-label="Dans le pack">' + b.contenu.map(function (c) {
            var p = produits[c.id];
            return '<li><span>' + (c.qte > 1 ? c.qte + ' × ' : '') + esc(p.nom) + (p.choix && p.id !== 'tshirt' ? ', au choix' : '') + '</span><span>' + euros(p.prix * c.qte) + '</span></li>';
          }).join('') + '</ul>' +
          '<div class="bq-box-foot">' +
            '<div><span class="bq-price bq-box-price">' + euros(b.prix) + '</span>' +
            '<span class="bq-was">au lieu de <s>' + euros(valeur) + '</s> à l\'unité</span></div>' +
            (out ? '<button type="button" class="bq-btn" disabled>Épuisé</button>'
                 : '<button type="button" class="bq-btn js-open-fiche" data-id="' + b.id + '">Composer mon pack</button>') +
          '</div>' +
        '</div></article>';
    }).join('');
  }

  // ---------- Rendu : grille ----------
  function renderGrid() {
    $('.js-grid').innerHTML = catalogue.produits.map(function (p) {
      var a = p.choix ? 'Choisir' : 'Ajouter', out = capacite(p) === 0;
      return '<article class="bq-card' + (out ? ' is-out' : '') + '">' +
        '<button type="button" class="bq-card-img js-open-fiche" data-id="' + p.id + '" aria-label="Voir la fiche : ' + esc(p.nom) + '">' + badgeStock(p) +
          '<img src="' + photo(p.photos[0]) + '" alt="' + esc(p.nom) + '" loading="lazy">' +
          (p.photos[1] ? '<img src="' + photo(p.photos[1]) + '" alt="" loading="lazy" aria-hidden="true">' : '') +
        '</button>' +
        '<h3 class="bq-card-name">' + esc(p.nom) + '</h3>' +
        '<p class="bq-card-court">' + esc(p.court) + '</p>' +
        '<div class="bq-card-foot"><span class="bq-price bq-card-price">' + euros(p.prix) + '</span>' +
        (out ? '<button type="button" class="bq-add" disabled>Épuisé</button>'
             : '<button type="button" class="bq-add js-quick-add" data-id="' + p.id + '" aria-label="' + a + ' : ' + esc(p.nom) + '">' + a + '</button>') + '</div>' +
      '</article>';
    }).join('');
  }

  // ---------- Fiche (produit ou pack) ----------
  var fiche = $('#fiche'), ficheId = null, ficheQte = 1;
  function ouvrirFiche(id) {
    var p = item(id); if (!vendable(p)) return;
    var pack = !!p.contenu;
    ficheId = id; ficheQte = 1;
    $('.js-gal-track').innerHTML = p.photos.map(function (k, i) {
      return '<img src="' + photo(k) + '" alt="' + esc(p.nom) + ', photo ' + (i + 1) + '"' + (i ? ' loading="lazy"' : '') + '>';
    }).join('');
    $('.js-gal-dots').innerHTML = p.photos.length > 1 ? p.photos.map(function (k, i) {
      return '<button type="button" aria-label="Photo ' + (i + 1) + '"' + (i ? '' : ' aria-current="true"') + ' data-i="' + i + '"></button>';
    }).join('') : '';
    $('.js-gal-track').scrollLeft = 0;
    $('.js-fiche-court').textContent = pack ? 'Pack de Noël' : p.court;
    $('#fiche-nom').textContent = p.nom;
    $('.js-fiche-accroche').textContent = p.accroche;
    $('.js-fiche-prix').innerHTML = euros(p.prix) + (pack ? ' <span class="bq-was-inline">au lieu de <s>' + euros(valeurPack(p)) + '</s></span>' : '');
    $('.js-fiche-desc').textContent = pack ? '' : p.description;
    $('.js-fiche-details').innerHTML = pack
      ? p.contenu.map(function (c) { var x = produits[c.id]; return '<dt>' + c.qte + ' ×</dt><dd>' + esc(x.nom) + ', ' + esc(x.court.toLowerCase()) + '</dd>'; }).join('')
      : p.details.map(function (d) { return '<dt>' + esc(d[0]) + '</dt><dd>' + esc(d[1]) + '</dd>'; }).join('');
    $('.js-fiche-choix').innerHTML = (p.choix || []).map(function (c, i) {
      return '<fieldset class="bq-options"><legend>' + esc(c.nom) + '</legend><div class="bq-chips">' +
        c.valeurs.map(function (v) {
          var ch = []; ch[i] = v;
          // un choix est épuisé si une pièce qui dépend de lui (ex. tshirt-{0}) n'est plus disponible
          var vide = composants(p).some(function (k) {
            if (k.modele.indexOf('{' + i + '}') === -1) return false;
            var ref = refDe(k.modele, ch), dansPanier = besoinsDe(cart.lignes)[ref] || 0;
            return dispo(ref) - dansPanier < k.qte;
          });
          return '<label><input type="radio" name="choix-' + i + '" value="' + esc(v) + '"' + (vide ? ' disabled' : '') + '><span>' + esc(v) + (vide ? ' · épuisé' : '') + '</span></label>';
        }).join('') +
        '</div>' + (c.aide ? '<p class="bq-help">' + esc(c.aide) + '</p>' : '') + '</fieldset>';
    }).join('');
    $('.js-qty').textContent = '1';
    $('.js-fiche-err').textContent = '';
    if (fiche.showModal) fiche.showModal(); else fiche.setAttribute('open', '');
    fiche.scrollTop = 0;
    track('boutique_fiche', { produit: id });
  }
  function fermerFiche() { if (fiche.close) fiche.close(); else fiche.removeAttribute('open'); }

  $('.js-gal-track').addEventListener('scroll', function () {
    var t = this, i = Math.round(t.scrollLeft / t.clientWidth);
    $$('.js-gal-dots button').forEach(function (b, j) { b.setAttribute('aria-current', String(i === j)); });
  });
  $('.js-gal-dots').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    var t = $('.js-gal-track'); t.scrollTo({ left: t.clientWidth * Number(b.dataset.i), behavior: 'smooth' });
  });
  $('.js-qty-moins').addEventListener('click', function () { ficheQte = Math.max(1, ficheQte - 1); $('.js-qty').textContent = ficheQte; });
  $('.js-qty-plus').addEventListener('click', function () { ficheQte = Math.min(20, ficheQte + 1); $('.js-qty').textContent = ficheQte; });
  $('.js-fiche-add').addEventListener('click', function () {
    var p = item(ficheId), choix = [], manque = null;
    (p.choix || []).forEach(function (c, i) {
      var r = $('.js-fiche-choix input[name="choix-' + i + '"]:checked');
      if (r) choix.push(r.value); else if (!manque) manque = c.nom;
    });
    if (manque) { $('.js-fiche-err').textContent = 'Il manque un choix : ' + manque.toLowerCase() + '.'; return; }
    var err = ajouter(ficheId, choix, ficheQte);
    if (err) { $('.js-fiche-err').textContent = err; return; }
    fermerFiche();
  });
  $('.js-close-fiche').addEventListener('click', fermerFiche);
  fiche.addEventListener('click', function (e) { if (e.target === fiche) fermerFiche(); });

  // ---------- Tiroir panier ----------
  var drawer = $('#panier'), overlay = $('.js-overlay'), dernierFocus = null;
  function ouvrirPanier() {
    dernierFocus = document.activeElement;
    overlay.hidden = false; drawer.classList.add('open'); drawer.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    setTimeout(function () { $('.js-close-cart', drawer).focus(); }, 50);
    track('boutique_panier_ouvert', { articles: nbArticles() });
  }
  function fermerPanier() {
    overlay.hidden = true; drawer.classList.remove('open'); drawer.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
    if (dernierFocus && dernierFocus.focus) dernierFocus.focus();
  }
  overlay.addEventListener('click', fermerPanier);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && drawer.classList.contains('open')) fermerPanier(); });

  var noteRetour = ''; // message affiché dans le panier au retour d'un paiement abandonné
  function renderCart() {
    if (!catalogue) return;
    cart.lignes = cart.lignes.filter(function (l) { return vendable(item(l.id)); });
    var n = nbArticles(), st = sousTotal();
    var count = $('.js-cart-count'); count.textContent = n; count.dataset.n = n;
    $('.js-open-cart').setAttribute('aria-label', n ? 'Ouvrir le panier, ' + n + ' article' + (n > 1 ? 's' : '') : 'Ouvrir le panier');
    $('.js-cart-empty').hidden = n > 0;
    $('.js-cart-foot').hidden = n === 0;
    $('.js-fab').hidden = n === 0;
    $('.js-fab-total').textContent = euros(st);
    $('.js-cart-lines').innerHTML = cart.lignes.map(function (l, i) {
      var it = item(l.id);
      var meta = choixTexte(it, l.choix || []) || (it.contenu ? contenuTexte(it) : it.court);
      return '<li class="bq-line">' +
        '<img src="' + photo(it.visuel || it.photos[0]) + '" alt="">' +
        '<div><div class="bq-line-name">' + esc(it.nom) + '</div><div class="bq-line-meta">' + esc(meta) + '</div>' +
          '<div class="bq-qty" role="group" aria-label="Quantité de ' + esc(it.nom) + '">' +
            '<button type="button" data-act="moins" data-i="' + i + '" aria-label="Retirer un">−</button>' +
            '<output>' + l.qte + '</output>' +
            '<button type="button" data-act="plus" data-i="' + i + '" aria-label="Ajouter un">+</button>' +
          '</div></div>' +
        '<div class="bq-line-right"><span class="bq-line-price">' + euros(it.prix * l.qte) + '</span>' +
          '<button type="button" class="bq-remove" data-act="suppr" data-i="' + i + '">Retirer</button></div>' +
      '</li>';
    }).join('');
    $$('input[name="livraison"]').forEach(function (r) { r.checked = r.value === cart.livraison; });
    var envoi = modeEnvoi(), port = fraisPort();
    $('.js-envoi-nom').textContent = envoi.nom;
    $('.js-envoi-detail').textContent = envoi.detail;
    $('.js-envoi-prix').textContent = euros(envoi.prix);
    $('.js-subtotal').textContent = euros(st);
    $('.js-shipping').textContent = port ? euros(port) : 'Offert';
    $('.js-total').textContent = euros(st + port);
    $('.js-cart-err').textContent = noteRetour;
  }
  $('.js-cart-lines').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-act]'); if (!b) return;
    noteRetour = '';
    var l = cart.lignes[Number(b.dataset.i)]; if (!l) return;
    if (b.dataset.act === 'plus') {
      var d = depassement([{ id: l.id, choix: l.choix, qte: 1 }]);
      if (d) { toast(messageStock(d)); return; }
      l.qte = Math.min(20, l.qte + 1);
    }
    if (b.dataset.act === 'moins') l.qte -= 1;
    if (b.dataset.act === 'suppr' || l.qte < 1) cart.lignes.splice(Number(b.dataset.i), 1);
    save(); renderCart(); renderPacks(); renderGrid();
  });
  $$('input[name="livraison"]').forEach(function (r) {
    r.addEventListener('change', function () { noteRetour = ''; cart.livraison = r.value; save(); renderCart(); });
  });

  // ---------- Commander : Stripe Checkout ----------
  $('.js-checkout').addEventListener('click', function () {
    var btn = this, err = $('.js-cart-err');
    btn.disabled = true; btn.textContent = 'On prépare le paiement…'; err.textContent = ''; noteRetour = '';
    track('boutique_commander', { articles: nbArticles(), total: (sousTotal() + fraisPort()) / 100, livraison: cart.livraison });
    fetch('/api/checkout', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lignes: cart.lignes, livraison: cart.livraison })
    }).then(function (r) { return r.json().then(function (d) { if (!r.ok || !d.url) throw new Error(d.error || ''); return d; }); })
      .then(function (d) { memoriserCommande(); location.href = d.url; })
      .catch(function (e) {
        chargerStock();
        btn.disabled = false; btn.textContent = 'Commander';
        err.textContent = e.message || 'Le paiement ne répond pas pour l\'instant. Réessayez dans un moment, ou écrivez-nous à bonjour@libertecherie.paris.';
      });
  });

  // ---------- Retour de Stripe ----------
  // Avant de partir payer, on garde une copie du panier : elle sert au récapitulatif affiché au retour.
  var KEY_CMD = 'lc_commande_en_cours';
  function memoriserCommande() {
    try {
      var mode = cart.livraison === 'retrait' ? 'retrait' : (modeEnvoi() === catalogue.livraison.courrier ? 'courrier' : 'colissimo');
      localStorage.setItem(KEY_CMD, JSON.stringify({
        mode: mode, port: fraisPort(), total: sousTotal() + fraisPort(), articles: nbArticles(),
        lignes: cart.lignes.map(function (l) {
          var it = item(l.id);
          return { nom: it.nom, meta: choixTexte(it, l.choix || []) || (it.contenu ? contenuTexte(it) : ''), qte: l.qte, prix: it.prix * l.qte };
        })
      }));
    } catch (e) {}
  }
  var SUITE = {
    colissimo: 'On prépare votre colis depuis Paris. Dès qu\'il part, vous recevez un second email avec le numéro de suivi Colissimo.',
    courrier: 'Vos cartes partent par courrier depuis Paris. On vous prévient par email le jour de l\'envoi.',
    retrait: 'On vous écrit dès que votre commande est prête à être retirée à Kaskad République, 5 rue Bouchardon, Paris 10e.'
  };
  var merci = $('#merci');
  function fermerMerci() { if (merci.close) merci.close(); else merci.removeAttribute('open'); }
  $$('.js-close-merci').forEach(function (b) { b.addEventListener('click', fermerMerci); });
  merci.addEventListener('click', function (e) { if (e.target === merci) fermerMerci(); });
  function notice() {
    var c = params.get('commande');
    if (c !== 'merci' && c !== 'annulee') return;
    // l'adresse redevient /boutique : un rafraîchissement ne réaffiche pas le message
    try { history.replaceState(null, '', location.pathname); } catch (e) {}
    if (c === 'annulee') {
      if (cart.lignes.length) { noteRetour = 'Le paiement n\'a pas été fait. Votre panier vous attend, rien n\'a bougé.'; renderCart(); ouvrirPanier(); }
      return;
    }
    var cmd = null;
    try { cmd = JSON.parse(localStorage.getItem(KEY_CMD)); localStorage.removeItem(KEY_CMD); } catch (e) {}
    cart.lignes = []; save(); renderCart();
    if (cmd && cmd.lignes && cmd.lignes.length) {
      $('.js-merci-lignes').innerHTML = cmd.lignes.map(function (l) {
        return '<li><span><b>' + l.qte + ' × ' + esc(l.nom) + '</b>' + (l.meta ? '<small>' + esc(l.meta) + '</small>' : '') + '</span><em>' + euros(l.prix) + '</em></li>';
      }).join('');
      $('.js-merci-envoi').textContent = cmd.mode === 'retrait' ? 'Retrait à Kaskad République' : (cmd.mode === 'courrier' ? 'Envoi par courrier' : 'Livraison Colissimo');
      $('.js-merci-port').textContent = cmd.port ? euros(cmd.port) : 'Offert';
      $('.js-merci-total').textContent = euros(cmd.total);
      $('.js-merci-suite').textContent = SUITE[cmd.mode] || SUITE.colissimo;
      $('.js-merci-recap').hidden = false;
    }
    if (merci.showModal) merci.showModal(); else merci.setAttribute('open', '');
    track('boutique_achat', cmd ? { total: cmd.total / 100, articles: cmd.articles, livraison: cmd.mode } : {});
  }

  // ---------- Délégation des clics ----------
  document.addEventListener('click', function (e) {
    var t = e.target.closest('.js-open-cart'); if (t) { e.preventDefault(); ouvrirPanier(); return; }
    t = e.target.closest('.js-close-cart'); if (t) { fermerPanier(); return; }
    t = e.target.closest('.js-open-fiche'); if (t) { ouvrirFiche(t.dataset.id); return; }
    t = e.target.closest('.js-quick-add'); if (t) {
      var p = produits[t.dataset.id];
      if (p.choix) { ouvrirFiche(p.id); return; }
      var err = ajouter(p.id, [], 1);
      if (err) { toast(err); return; }
      var bouton = $('.js-quick-add[data-id="' + p.id + '"]');
      if (bouton) {
        bouton.classList.add('done'); bouton.textContent = 'Ajouté ✓';
        setTimeout(function () { bouton.classList.remove('done'); bouton.textContent = 'Ajouter'; }, 1600);
      }
    }
  });

  // ---------- Aperçu des deux saisons (?apercu=1) ----------
  if (params.get('apercu') === '1') {
    var pv = $('.js-preview'); pv.hidden = false;
    pv.addEventListener('click', function (e) { var b = e.target.closest('button[data-saison]'); if (b) appliquerSaison(b.dataset.saison); });
  }

  // ---------- Démarrage ----------
  appliquerSaison(saison);
  fetch('assets/boutique-catalogue.json', { headers: { Accept: 'application/json' } })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      catalogue = data;
      data.produits.forEach(function (p) { produits[p.id] = p; });
      data.packs.forEach(function (b) { packs[b.id] = b; });
      renderPacks(); renderGrid(); renderCart(); notice();
      chargerStock();
      var cible = params.get('produit'); if (cible && item(cible)) ouvrirFiche(cible);
    })
    .catch(function () {
      $('.js-grid').innerHTML = '<p class="bq-sec-intro">La boutique fait une petite pause. Revenez dans un instant.</p>';
    });
})();
