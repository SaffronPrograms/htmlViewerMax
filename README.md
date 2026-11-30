# HTML Viewer Max

GitHub Pages edition of HTML Viewer.

## Chat backend: Firebase

The chat now uses **Firebase Realtime Database** for messages and **Firebase Storage** for pictures. It no longer needs the Cloudflare Worker or Google Apps Script endpoints.

### One-time Firebase setup

1. Create a Firebase project at https://console.firebase.google.com/.
2. Add a **Web app** to the project. Copy its `firebaseConfig` values into `js/firebase-config.js`. Keep the property names and paste the exact values supplied by Firebase.
3. In **Build → Authentication → Sign-in method**, enable **Anonymous**.
4. In **Authentication → Settings → Authorized domains**, add `saffronprograms.github.io`.
5. In **Build → Realtime Database**, create a database. Copy its database URL into `databaseURL` in `js/firebase-config.js`.
6. Open the Realtime Database **Rules** tab and replace the rules with the contents of `database.rules.json`.
7. In **Build → Storage**, create the default bucket. Make sure `storageBucket` in `js/firebase-config.js` matches the exact bucket value from your Firebase web-app config.
8. Open Storage **Rules** and replace them with the contents of `storage.rules`.

After saving the config and rules, reload the GitHub Pages site and open the chat. The first visit automatically signs the browser in anonymously.

### Data and security notes

- Firebase web-app config values are public by design; the Security Rules are what protect the database and files. Do not put service-account keys or Admin SDK credentials in this repository.
- The Realtime Database rules limit reads to paginated chat queries and allow authenticated anonymous users to add new messages only.
- Storage allows signed-in users to read chat pictures, limits uploads to 300 KB PNG/JPEG/GIF files, and prevents users from replacing other uploads.
- The existing chat history in the old Apps Script spreadsheet is **not automatically copied** to Firebase. The new Firebase chat starts with an empty history unless the old messages are migrated separately.
- The current GitHub Pages adapter does not enable staff moderation or account-based roles; those controls remain disabled as before.
- The old Cloudflare Worker is no longer used by the menu. Deleting or disabling its deployed copy is a separate step in Cloudflare.

## Local development

Serve the repository over HTTP(S), rather than opening `menu.html` as a `file://` URL. For local testing, add the local host to Firebase Authentication's authorized domains and use the same Firebase project.
