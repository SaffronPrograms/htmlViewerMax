# HTML Viewer Max

GitHub Pages edition of HTML Viewer.

## Chat backend: Firebase

The chat uses **Firebase Realtime Database** for text messages and compressed chat pictures. It does not use Cloudflare Workers, Google Apps Script, Firestore, or Firebase Storage.

### One-time Firebase setup

1. Create a Firebase project at https://console.firebase.google.com/.
2. Add a **Web app** to the project. Copy its `firebaseConfig` values into `js/firebase-config.js`.
3. In **Build → Authentication → Sign-in method**, enable **Anonymous**.
4. In **Authentication → Settings → Authorized domains**, add `saffronprograms.github.io`.
5. In **Build → Realtime Database**, create a database. Copy its database URL into `databaseURL` in `js/firebase-config.js`.
6. Open the Realtime Database **Rules** tab and replace the rules with the contents of `database.rules.json`.

After saving the config and rules, reload the GitHub Pages site and open the chat. The first visit automatically signs the browser in anonymously.

### Data and security notes

- Firebase web-app config values are public by design; Realtime Database Security Rules protect the data. Never put service-account keys or Admin SDK credentials in this repository.
- The database rules limit chat reads to the latest 60 messages per query and allow authenticated anonymous users to add new messages only.
- Pictures are compressed in the browser and limited to approximately 300 KB. They are stored as Base64 in Realtime Database, so no Storage bucket or billing-plan upgrade is required.
- Signed-in anonymous users can read chat history and pictures. Rules prevent users from modifying other users' messages or deleting other users' pictures.
- Existing history in the old Apps Script spreadsheet is **not automatically copied**. The Firebase chat starts empty unless those messages are migrated separately.
- Staff moderation and account-based roles remain disabled in this GitHub Pages adapter.
- The old Cloudflare Worker and Apps Script endpoints are retired. Disable the deployed Worker and old Apps Script web apps in their respective consoles. The old source was committed to repository history, so rotate any credentials those services used; deleting the current files does not erase past commits.

## Local development

Serve the repository over HTTP(S), rather than opening `menu.html` as a `file://` URL. For local testing, add the local host to Firebase Authentication's authorized domains and use the same Firebase project.
