/** Types et erreur communs aux régies réelles (LinkedIn Ads, Google Ads). Aucun import : pas de cycle. */
export class ErreurRegie extends Error {
  constructor(public statut: number, message: string, public code?: string) { super(message); }
  /** Jeton refusé : il faut reconnecter le compte. */
  get jetonInvalide() { return this.statut === 401 || /invalid_grant|expired|revoked|UNAUTHENTICATED/i.test(`${this.code} ${this.message}`); }
}
export interface Jetons { access_token: string; expires_in: number; refresh_token?: string; refresh_token_expires_in?: number; scope?: string }
export interface JourStat { date: string; impressions: number; clics: number; depense_cents: number; leads: number }
