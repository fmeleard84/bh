/**
 * Lieux qui rendent un profil « cohérent » avec un département : nom du département,
 * grandes villes, région (actuelle et, quand l'usage persiste, ancienne). Formes
 * normalisées (minuscules, sans accents ni ponctuation), comme `normaliser` les produit.
 * Couvre toute la France, outre-mer compris : une ligne peut cibler n'importe quel département.
 */
const R = {
  ara: "auvergne rhone alpes", bfc: "bourgogne franche comte", bre: "bretagne", cvl: "centre val de loire",
  cor: "corse", ges: "grand est", hdf: "hauts de france", idf: "ile de france", nor: "normandie",
  naq: "nouvelle aquitaine", occ: "occitanie", pdl: "pays de la loire", pac: "provence alpes cote d azur",
};

const LIEUX: Record<string, string[]> = {
  "01": ["ain", "bourg en bresse", R.ara],
  "02": ["aisne", "laon", "saint quentin", "soissons", R.hdf, "picardie"],
  "03": ["allier", "moulins", "montlucon", "vichy", R.ara, "auvergne"],
  "04": ["alpes de haute provence", "digne", "manosque", R.pac, "provence"],
  "05": ["hautes alpes", "gap", "briancon", R.pac],
  "06": ["alpes maritimes", "nice", "cote d azur", "cannes", "antibes", "grasse", R.pac],
  "07": ["ardeche", "privas", "annonay", "aubenas", R.ara],
  "08": ["ardennes", "charleville mezieres", "sedan", R.ges, "champagne ardenne"],
  "09": ["ariege", "foix", "pamiers", R.occ],
  "10": ["aube", "troyes", R.ges, "champagne ardenne"],
  "11": ["aude", "carcassonne", "narbonne", R.occ],
  "12": ["aveyron", "rodez", "millau", R.occ],
  "13": ["bouches du rhone", "marseille", "aix en provence", "arles", "provence", R.pac],
  "14": ["calvados", "caen", "lisieux", "bayeux", R.nor],
  "15": ["cantal", "aurillac", R.ara, "auvergne"],
  "16": ["charente", "angouleme", "cognac", R.naq],
  "17": ["charente maritime", "la rochelle", "saintes", "rochefort", "royan", R.naq],
  "18": ["cher", "bourges", "vierzon", R.cvl],
  "19": ["correze", "tulle", "brive", R.naq, "limousin"],
  "21": ["cote d or", "dijon", "beaune", R.bfc, "bourgogne"],
  "22": ["cotes d armor", "saint brieuc", "lannion", R.bre],
  "23": ["creuse", "gueret", R.naq, "limousin"],
  "24": ["dordogne", "perigueux", "bergerac", "perigord", R.naq],
  "25": ["doubs", "besancon", "montbeliard", "pontarlier", R.bfc, "franche comte"],
  "26": ["drome", "valence", "montelimar", "romans", R.ara],
  "27": ["eure", "evreux", "vernon", R.nor],
  "28": ["eure et loir", "chartres", "dreux", R.cvl],
  "29": ["finistere", "brest", "quimper", "morlaix", R.bre],
  "2A": ["corse du sud", "ajaccio", "porto vecchio", R.cor],
  "2B": ["haute corse", "bastia", "calvi", "corte", R.cor],
  "30": ["gard", "nimes", "ales", R.occ],
  "31": ["haute garonne", "toulouse", R.occ],
  "32": ["gers", "auch", R.occ],
  "33": ["gironde", "bordeaux", "libourne", "arcachon", "merignac", R.naq],
  "34": ["herault", "montpellier", "beziers", "sete", R.occ],
  "35": ["ille et vilaine", "rennes", "saint malo", "fougeres", R.bre],
  "36": ["indre", "chateauroux", R.cvl],
  "37": ["indre et loire", "tours", "amboise", "chinon", R.cvl, "touraine"],
  "38": ["isere", "grenoble", "vienne", "bourgoin jallieu", R.ara],
  "39": ["jura", "lons le saunier", "dole", R.bfc, "franche comte"],
  "40": ["landes", "mont de marsan", "dax", R.naq],
  "41": ["loir et cher", "blois", "vendome", R.cvl],
  "42": ["loire", "saint etienne", "roanne", R.ara],
  "43": ["haute loire", "le puy en velay", R.ara, "auvergne"],
  "44": ["loire atlantique", "nantes", "saint nazaire", R.pdl],
  "45": ["loiret", "orleans", "montargis", R.cvl],
  "46": ["lot", "cahors", "figeac", R.occ],
  "47": ["lot et garonne", "agen", "marmande", "villeneuve sur lot", R.naq],
  "48": ["lozere", "mende", R.occ],
  "49": ["maine et loire", "angers", "cholet", "saumur", R.pdl, "anjou"],
  "50": ["manche", "saint lo", "cherbourg", "granville", R.nor],
  "51": ["marne", "reims", "chalons en champagne", "epernay", R.ges, "champagne ardenne"],
  "52": ["haute marne", "chaumont", "saint dizier", R.ges, "champagne ardenne"],
  "53": ["mayenne", "laval", R.pdl],
  "54": ["meurthe et moselle", "nancy", "luneville", R.ges, "lorraine"],
  "55": ["meuse", "bar le duc", "verdun", R.ges, "lorraine"],
  "56": ["morbihan", "vannes", "lorient", R.bre],
  "57": ["moselle", "metz", "thionville", "forbach", R.ges, "lorraine"],
  "58": ["nievre", "nevers", R.bfc, "bourgogne"],
  "59": ["nord", "lille", "dunkerque", "valenciennes", "roubaix", "tourcoing", "douai", R.hdf, "nord pas de calais"],
  "60": ["oise", "beauvais", "compiegne", "creil", R.hdf, "picardie"],
  "61": ["orne", "alencon", "argentan", R.nor],
  "62": ["pas de calais", "arras", "calais", "boulogne sur mer", "lens", "bethune", R.hdf, "nord pas de calais"],
  "63": ["puy de dome", "clermont ferrand", "riom", R.ara, "auvergne"],
  "64": ["pyrenees atlantiques", "pau", "bayonne", "biarritz", "pays basque", "bearn", R.naq],
  "65": ["hautes pyrenees", "tarbes", "lourdes", R.occ],
  "66": ["pyrenees orientales", "perpignan", "roussillon", R.occ],
  "67": ["bas rhin", "strasbourg", "haguenau", "alsace", R.ges],
  "68": ["haut rhin", "colmar", "mulhouse", "alsace", R.ges],
  "69": ["rhone", "lyon", "villeurbanne", "villefranche sur saone", R.ara],
  "70": ["haute saone", "vesoul", R.bfc, "franche comte"],
  "71": ["saone et loire", "macon", "chalon sur saone", "le creusot", R.bfc, "bourgogne"],
  "72": ["sarthe", "le mans", R.pdl],
  "73": ["savoie", "chambery", "albertville", R.ara],
  "74": ["haute savoie", "annecy", "annemasse", "thonon", R.ara],
  "75": ["paris", R.idf],
  "76": ["seine maritime", "rouen", "le havre", "dieppe", R.nor],
  "77": ["seine et marne", "melun", "meaux", "marne la vallee", R.idf],
  "78": ["yvelines", "versailles", "saint germain en laye", R.idf],
  "79": ["deux sevres", "niort", R.naq],
  "80": ["somme", "amiens", "abbeville", R.hdf, "picardie"],
  "81": ["tarn", "albi", "castres", R.occ],
  "82": ["tarn et garonne", "montauban", R.occ],
  "83": ["var", "toulon", "frejus", "draguignan", "provence", R.pac],
  "84": ["vaucluse", "avignon", "carpentras", "orange", "provence", R.pac],
  "85": ["vendee", "la roche sur yon", "les sables d olonne", R.pdl],
  "86": ["vienne", "poitiers", "chatellerault", R.naq],
  "87": ["haute vienne", "limoges", R.naq, "limousin"],
  "88": ["vosges", "epinal", "saint die", R.ges, "lorraine"],
  "89": ["yonne", "auxerre", "sens", "chablis", R.bfc, "bourgogne"],
  "90": ["territoire de belfort", "belfort", R.bfc, "franche comte"],
  "91": ["essonne", "evry", "massy", R.idf],
  "92": ["hauts de seine", "nanterre", "boulogne billancourt", "la defense", R.idf],
  "93": ["seine saint denis", "bobigny", "saint denis", "montreuil", R.idf],
  "94": ["val de marne", "creteil", "vitry sur seine", "rungis", R.idf],
  "95": ["val d oise", "cergy", "pontoise", "roissy", R.idf],
  "971": ["guadeloupe", "pointe a pitre", "basse terre"],
  "972": ["martinique", "fort de france"],
  "973": ["guyane", "cayenne"],
  "974": ["la reunion", "reunion", "saint denis", "saint pierre", "le port"],
  "976": ["mayotte", "mamoudzou"],
};

export function lieuxDuDepartement(code: string | null | undefined): string[] {
  return LIEUX[(code ?? "").toUpperCase()] ?? [];
}

/** Régions (actuelles et outre-mer) reconnues dans un message, forme normalisée. */
const REGIONS = [...Object.values(R), "guadeloupe", "martinique", "guyane", "reunion", "mayotte"];

/** Regroupements de départements nommés couramment, forme normalisée. */
const DOM = ["971", "972", "973", "974", "976"];
const GROUPES: Record<string, string[]> = {
  antilles: ["971", "972"],
  "ocean indien": ["974", "976"],
  dom: DOM, drom: DOM, "dom tom": DOM, "outre mer": DOM, ultramarins: DOM, ultramarin: DOM,
};

/**
 * Départements de la zone que le dirigeant nomme dans son message (régions, ou départements cités
 * par leur nom). null si le message ne nomme aucune région : rien à contrôler.
 * Sert à retirer les départements qu'un modèle ajoute hors de la zone demandée (Qwen ajoutait
 * « 2A, 2B » à une cible « Normandie », recopiés de l'exemple de format de la consigne).
 */
export function departementsDeLaZone(texteNormalise: string): Set<string> | null {
  const t = ` ${texteNormalise.replace(/grande bretagne/g, " ")} `;
  const regions = REGIONS.filter((r) => t.includes(` ${r} `));
  // Regroupements usuels qui ne sont pas des régions (« les Antilles et la Guyane ») : sans eux,
  // « Antilles » n'était pas reconnu et la Guadeloupe et la Martinique étaient retirées.
  const groupes = Object.entries(GROUPES).filter(([g]) => t.includes(` ${g} `));
  if (!regions.length && !groupes.length) return null;
  const zone = new Set<string>(groupes.flatMap(([, codes]) => codes));
  for (const [code, lieux] of Object.entries(LIEUX)) {
    if (lieux.some((l) => regions.includes(l))) zone.add(code);
    // Département cité par son nom en plus de la région (pas par son numéro : « 10 à 50 salariés »).
    if (t.includes(` ${lieux[0]} `)) zone.add(code);
  }
  return zone;
}
