const echapper = (texte) => String(texte).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function pageAvis(avis) {
  return `<ul>${avis.map((a) => `<li><a href="/membre?nom=${encodeURIComponent(a.auteur)}" title="${echapper(a.auteur)}">${echapper(a.auteur)}</a> ${a.texte}</li>`).join('')}</ul>`;
}

/** Articles d'une page (numérotée à partir de 1). */
export function paginer(articles, page, parPage = 10) {
  const debut = page * parPage;
  return { articles: articles.slice(debut, debut + parPage), pages: Math.floor(articles.length / parPage) };
}

/** Articles recommandés : ceux des autres paniers qui contiennent un même article, sans doublon. */
export function recommander(panier, paniers) {
  const resultat = [];
  for (const autre of paniers) {
    if (!autre.some((id) => panier.includes(id))) continue;
    for (const id of autre) if (!panier.includes(id) && !resultat.includes(id)) resultat.push(id);
  }
  return resultat;
}
