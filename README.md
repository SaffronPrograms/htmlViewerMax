# HTML Viewer Max

GitHub Pages edition of HTML Viewer.

## Chat backend: Firebase

The chat uses **Firebase Realtime Database** for text messages and compressed chat pictures. Visitors sign in with **Google Authentication**. The project does not use Cloudflare Workers, Google Apps Script, Firestore, or Firebase Storage.

### One-time Firebase setup

1. Create a Firebase project and register a Web app. The configuration is in `js/firebase-config.js`.
2. In **Build → Authentication → Sign-in method**, enable **Google**.
3. In **Authentication → Settings → Authorized domains**, add `saffronprograms.github.io`.
4. In **Build → Realtime Database**, create a database.
5. Open the Realtime Database **Rules** tab and publish the contents of `database.rules.json`.

After enabling Google sign-in and publishing the rules, reload the GitHub Pages site and use **Continue with Google** in Chat.

### Data and security notes

- Firebase web-app config values are public by design; Realtime Database Security Rules protect the data. Never put service-account keys or Admin SDK credentials in this repository.
- The database rules require a verified Google identity, limit chat reads to the latest 60 messages per query, and allow authenticated users to add new messages only. Google email addresses are not written into public chat messages; only the Google profile display name is shown.
- Chat pictures are compressed in the browser, limited to approximately 300 KB, and stored as Base64 in Realtime Database. They do not use Firebase Storage.
- Existing anonymous sessions are upgraded to Google sign-in when possible. If the Google account is already linked to another Firebase account, the adapter signs into that account instead.
- Existing history in the old Apps Script spreadsheet is **not automatically copied**. The Firebase chat history remains in the Realtime Database.
- Staff moderation, online presence, and account-based roles are not provided by this client-only Firebase edition.
- The old Cloudflare Worker and Apps Script endpoints are retired.

## Local development

Serve the repository over HTTP(S), rather than opening `menu.html` as a `file://` URL. For local testing, add the local host to Firebase Authentication's authorized domains.
