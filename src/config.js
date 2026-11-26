// Site-wide settings. Everything that differs between deployments lives here.

export const BASE = import.meta.env?.BASE_URL ?? '/';
export const asset = (p) => `${BASE}${p.replace(/^\//, '')}`;

export const CONFIG = {
  repo: 'https://github.com/ItsAkashPandey/PhenoAI-2.0',
  package: 'https://github.com/ItsAkashPandey/phenoAI-package',
  paper: 'https://doi.org/10.1016/j.ecoinf.2025.103134',
  contactEmail: 'pheno@bhoomicam.com',
  // Form delivery. FormSubmit forwards JSON posts to the inbox above; the first
  // submission sends a one-time activation mail to that address.
  formEndpoint: 'https://formsubmit.co/ajax/pheno@bhoomicam.com',
};
