# HTML Viewer Max

GitHub Pages edition of HTML Viewer.

## Chat backend: Firebase

The viewer requires a player account using **Firebase Authentication (Email/Password)** and **Firebase Realtime Database**. Players register and sign in using a username and password; no Google sign-in or real email address is required for regular accounts. Chat automatically uses the signed-in account and displays each sender's registered account username from their public profile. Data Management stays accessible while signed out so players can create an account or log in.

### One-time Firebase setup

1. Create a Firebase project and register a Web app. The configuration is in `js/firebase-config.js`.
2. In **Build → Authentication → Sign-in method**, enable **Email/Password**. Anonymous sign-in is not required.
3. In **Authentication → Settings → Authorized domains**, add `saffronprograms.github.io`.
4. In **Build → Realtime Database**, create a database.
5. Open the Realtime Database **Rules** tab and publish the contents of `database.rules.json`.

After enabling Email/Password sign-in and publishing the rules, reload the GitHub Pages site, open Data Management, create an account or sign in, then open Chat. Chat joins automatically under the signed-in account. The menu's **Online** panel lists active account names. A visitor is removed automatically when their database connection disconnects.

### Data and security notes

- Firebase web-app config values are public by design; Realtime Database Security Rules protect the data. Never put service-account keys or Admin SDK credentials in this repository.
- The database rules require Firebase authentication, limit chat reads to the latest 60 messages per query, and restrict chat editing, deletion, bans, and moderator assignment to authorized staff. Chat displays the registered account username and profile for each sender; there is no separate chat alias. Account identity is also used internally for moderation.
- Presence is stored separately for each browser-tab connection. Signed-in users can read the online list, but each account can only write its own presence records. The People page lists registered account names, public profile details, and online status. Select a person in People, the Online panel, or a chat message to open their profile; players can edit their own profile in Settings. Firebase removes a connection record on disconnect.
- Chat pictures are compressed in the browser, limited to approximately 300 KB, and stored as Base64 in Realtime Database. They do not use Firebase Storage.
- Chat joins automatically as the signed-in account; no separate chat name or local chat-name setting is used. Firebase Authentication stores the signed-in account session for that browser. Signing out returns the viewer to Data Management.
- Existing history in the old Apps Script spreadsheet is **not automatically copied**. The Firebase chat history remains in the Realtime Database.
- Owners can appoint moderators by account username. Moderators can manage chat messages and user bans; only the owner can appoint or remove moderators.
- The old Cloudflare Worker and Apps Script endpoints are retired.

## Local development

Serve the repository over HTTP(S), rather than opening `menu.html` as a `file://` URL. For local testing, add the local host to Firebase Authentication's authorized domains.


## Accounts, profiles and cloud storage

- Enable **Email/Password** in Firebase Authentication. Regular accounts use private Firebase email-shaped aliases with username and password. The reserved `Garfield` owner account additionally requires an email address and email verification. Password recovery by email is not available for regular alias-based accounts.
- Data Management offers an account form and a per-account cloud backup for this browser's localStorage and IndexedDB. Firebase's own authentication database is excluded from backups.
- The server-storage allowance is 20 MiB per account, and Firebase rules enforce the combined Base64 backup chunks plus profile picture size. Backups are gzip-compressed where the browser supports it and uploaded in small chunks. Players can press **Save browser data to account** in Data Management, or enable **Automatically save browser data to your cloud account** in Settings. Auto-save checks for changes every five minutes while the menu remains open and the player is signed in; unchanged data is not uploaded again. The auto-save preference is stored on that browser. On a browser without a saved local backup fingerprint, auto-save will not overwrite an existing cloud backup until the player manually saves or restores it.
- Profile pictures, descriptions, and the in-game chat notification preference are stored with the account profile.
- **Owner identity:** the owner account is the registered account named `Garfield`. Its UID is resolved from the protected `accountNames/garfield` claim, so no UID is hardcoded into the public repository. Owner permissions still require that account's Firebase email to be verified. Publish the current `database.rules.json` in the Realtime Database Rules tab.
- The owner can then assign moderators using account usernames. Owner and moderator roles are checked by database rules, not just by hidden UI controls.
