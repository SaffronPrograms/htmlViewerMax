# HTML Viewer Max

GitHub Pages edition of HTML Viewer.

## Chat backend: Firebase

The chat uses **Firebase Realtime Database** for text messages, compressed chat pictures, and online presence. Visitors are automatically assigned a Firebase **anonymous authentication** session and choose their own chat display name. No Google sign-in is used.

### One-time Firebase setup

1. Create a Firebase project and register a Web app. The configuration is in `js/firebase-config.js`.
2. In **Build → Authentication → Sign-in method**, enable **Anonymous**. Google sign-in is not required and may be disabled.
3. In **Authentication → Settings → Authorized domains**, add `saffronprograms.github.io`.
4. In **Build → Realtime Database**, create a database.
5. Open the Realtime Database **Rules** tab and publish the contents of `database.rules.json`.

After enabling Anonymous sign-in and publishing the rules, reload the GitHub Pages site and choose a chat name. The menu's **Online** panel lists active chat names. A visitor is removed automatically when their database connection disconnects. Chat names are reserved case-insensitively in the `chatNames` node; visitors can change their name only to one that is not already reserved. Changing a name releases the previous name.

### Data and security notes

- Firebase web-app config values are public by design; Realtime Database Security Rules protect the data. Never put service-account keys or Admin SDK credentials in this repository.
- The database rules require Firebase authentication, limit chat reads to the latest 60 messages per query, and allow authenticated users to add new messages only. Public chat records contain a display name, not an email address.
- Presence is stored separately for each browser-tab connection. Visitors can read the online list, but each anonymous user can only write their own presence records. Firebase removes a connection record on disconnect.
- Chat-name reservations are stored at `chatNames/<normalized-name>`. Reservation is atomic, case-insensitive, and tied to the anonymous Firebase UID. A visitor can update or release only their own reservation.
- Chat pictures are compressed in the browser, limited to approximately 300 KB, and stored as Base64 in Realtime Database. They do not use Firebase Storage.
- Chat names are saved in the current browser's local storage. Anonymous Firebase identity is stored by Firebase Auth for that browser.
- Existing history in the old Apps Script spreadsheet is **not automatically copied**. The Firebase chat history remains in the Realtime Database.
- Staff moderation and account-based roles are not provided by this client-only Firebase edition.
- The old Cloudflare Worker and Apps Script endpoints are retired.

## Local development

Serve the repository over HTTP(S), rather than opening `menu.html` as a `file://` URL. For local testing, add the local host to Firebase Authentication's authorized domains.


## Accounts, profiles and cloud storage

- Enable **Email/Password** in Firebase Authentication. The account screen accepts a username and password; the adapter uses a private Firebase email-shaped username alias, so users do not need to provide an email address. Password recovery by email is not available with this username-only setup.
- Data Management offers an account form and a per-account cloud backup for this browser's localStorage and IndexedDB. Firebase's own authentication database is excluded from backups.
- The server-storage allowance is 20 MiB per account, measured using the encoded chunks and profile picture. Backups are gzip-compressed where the browser supports it and uploaded in small chunks.
- Profile pictures, descriptions, and the in-game chat notification preference are stored with the account profile.
- **Owner bootstrap:** register the account named `Garfield`, then copy its Firebase Authentication UID from Firebase Console → Authentication → Users. Set that UID as `ownerUid` in `js/firebase-config.js` and replace `__GARFIELD_UID__` in the Realtime Database rules with the same UID. Publish the updated rules. Never assign owner status based only on the public username.
- The owner can then assign moderators using account usernames. Owner and moderator roles are checked by database rules, not just by hidden UI controls.
