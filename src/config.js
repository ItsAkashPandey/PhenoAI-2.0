// Site-wide settings. Everything that differs between deployments lives here.

export const BASE = import.meta.env?.BASE_URL ?? '/';
export const asset = (p) => `${BASE}${p.replace(/^\//, '')}`;

export const CONFIG = {
  repo: 'https://github.com/ItsAkashPandey/PhenoAI-2.0',
  package: 'https://github.com/ItsAkashPandey/phenoAI-package',
  paper: 'https://doi.org/10.1016/j.ecoinf.2025.103134',
  contactEmail: 'hello@akashpandey.com',
  // Email copy of every form. FormSubmit forwards JSON posts to this inbox; the first
  // submission sends a one-time activation mail to that address.
  formEndpoint: 'https://formsubmit.co/ajax/hello@akashpandey.com',
  // Sign-in and the admin inbox (Firebase Authentication + Cloud Firestore). These values
  // are public by design; access is controlled by infra/firebase/firestore.rules.
  // Leave apiKey empty to run the site without accounts.
  firebase: {
    apiKey: 'AIzaSyB5H01HNjjNVNfm8aj3owsVdgW-1fXSrfs',
    authDomain: 'pheno-ai.firebaseapp.com',
    projectId: 'pheno-ai',
    appId: '1:960226093478:web:96376c9ea35465cff6c767',
  },
};
