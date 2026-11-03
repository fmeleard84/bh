/*
 * origine.js — garde la campagne d'origine d'une visite venue d'une annonce (paramètres utm de
 * l'adresse), SANS cookie ni stockage dans le navigateur : il recopie utm_source, utm_medium et
 * utm_campaign dans les liens et les formulaires du même site. Le formulaire qui reçoit la demande
 * (contact, rendez-vous, souscription) la transmet ainsi avec sa campagne. Rien ne sort du site.
 * À poser sur chaque page : <script defer src="/origine.js"></script>
 */
(function () {
  var CLES = ["utm_source", "utm_medium", "utm_campaign"];
  var ici = new URLSearchParams(location.search), o = [];
  CLES.forEach(function (k) { var v = ici.get(k); if (v && /^[\w.\-]{1,100}$/.test(v)) o.push([k, v]); });
  if (!o.length) return;
  function interne(url) {
    try { var u = new URL(url, location.href); return u.origin === location.origin ? u : null; } catch (e) { return null; }
  }
  function marquer() {
    var liens = document.querySelectorAll("a[href]");
    for (var i = 0; i < liens.length; i++) {
      var h = liens[i].getAttribute("href");
      if (!h || /^(#|mailto:|tel:|javascript:)/i.test(h)) continue;
      var u = interne(h);
      if (!u) continue;
      o.forEach(function (p) { if (!u.searchParams.has(p[0])) u.searchParams.set(p[0], p[1]); });
      liens[i].setAttribute("href", u.pathname + u.search + u.hash);
    }
    var formulaires = document.querySelectorAll("form");
    for (var j = 0; j < formulaires.length; j++) {
      var f = formulaires[j], a = interne(f.getAttribute("action") || location.pathname);
      if (!a) continue;
      if ((f.getAttribute("method") || "get").toLowerCase() === "get") {
        // Un formulaire GET remplace la requête de son action : l'origine voyage en champs cachés.
        o.forEach(function (p) {
          if (f.querySelector('input[name="' + p[0] + '"]')) return;
          var c = document.createElement("input"); c.type = "hidden"; c.name = p[0]; c.value = p[1]; f.appendChild(c);
        });
      } else {
        o.forEach(function (p) { if (!a.searchParams.has(p[0])) a.searchParams.set(p[0], p[1]); });
        f.setAttribute("action", a.pathname + a.search + a.hash);
      }
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", marquer); else marquer();
})();
