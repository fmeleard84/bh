/**
 * Exécuteurs des missions, enregistrés auprès de l'orchestrateur au chargement du worker :
 * « agent » (protocole de brief des spécialistes) et « tour_directeur ».
 * Une mission dont le type n'a pas d'exécuteur échoue définitivement, avec ce motif.
 */
import "../runtime-agent";
import "../directeur";
export { synchroniserCatalogue } from "../catalogue";
