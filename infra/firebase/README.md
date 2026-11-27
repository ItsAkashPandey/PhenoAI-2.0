# Sign-in and the admin inbox

PhenoAI 2.0 is a static site, so accounts and form submissions use Firebase
Authentication and Cloud Firestore directly from the browser. The free Spark plan
is enough. Without these settings the site still works: forms go by email only and
the account and admin pages say that sign-in is off.

## One-time setup (about ten minutes)

1. Go to https://console.firebase.google.com, choose **Add project**, name it (for
   example `phenoai`) and skip Google Analytics.
2. **Build > Authentication > Get started**. Under *Sign-in method* turn on
   **Google** (pick a support email) and **Email/Password**.
3. **Authentication > Settings > Authorized domains**: add `itsakashpandey.github.io`
   (keep `localhost` for testing).
4. **Build > Firestore Database > Create database**, production mode, a region near
   your users (for India, `asia-south1`).
5. **Firestore > Rules**: replace the text with the contents of `firestore.rules` in
   this folder and press **Publish**.
6. **Project settings (gear) > General > Your apps > Web (</>)**: register an app
   named `phenoai-web`, no hosting. Copy `apiKey`, `authDomain`, `projectId` and
   `appId` into `firebase` in `src/config.js`. These values are public by design;
   the rules decide who can read what.
7. Build and deploy the site.

## Making someone an administrator

1. The person signs in once on `/account/` (Google or email).
2. They open `/admin/`; the page shows their user ID.
3. In **Firestore > Data**, create collection `admins` and add a document whose
   **Document ID** is that user ID (add any field, for example `name`).
4. Reload `/admin/`. The inbox opens.

Admins see every contact message, camera registration and Studio feedback, the
profiles of people who signed up, and can mark a message new, replied or closed,
keep notes, reply by email and export people as CSV.

## What is stored

- `submissions`: form contents, sender name and email, time, status, notes.
- `profiles/{uid}`: name, email, institution, position, country, and optionally
  date of birth, postal address, phone and research interests. A profile is saved
  only after the person ticks the consent box, and they can delete it from
  `/account/`.
- `admins/{uid}`: who may open the inbox. Only editable in the console.

Email copies of each form still go through FormSubmit to the contact address in
`src/config.js` once that inbox has clicked FormSubmit's activation link.

Deploying rules from the command line instead of step 5:
`npx firebase-tools deploy --only firestore:rules --project <project-id>` from this folder.
