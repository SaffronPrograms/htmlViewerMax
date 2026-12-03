# HTML Viewer Max

GitHub Pages edition of HTML Viewer.

## Chat backend: Firebase

The viewer requires a player account using **Firebase Authentication (Email/Password)** and **Firebase Realtime Database**. Players register and sign in using a username and password; no Google sign-in or real email address is required. Chat display names are separate from account usernames. Data Management stays accessible while signed out so players can create an account or log in.

### One-time Firebase setup

1. Create a Firebase project and register a Web app. The configuration is in `js/firebase-config.js`.
2. In **Build → Authentication → Sign-in method**, enable **Email/Password**. Anonymous sign-in is not required.
3. In **Authentication → Settings → Authorized domains**, add `saffronprograms.github.io`.
4. In **Build → Realtime Database**, create a database.
5. Open the Realtime Database **Rules** tab and publish the contents of `database.rules.json`.

After enabling Email/Password sign-in and publishing the rules, reload the GitHub Pages site, open Data Management, create an account, and then join chat. The menu's **Online** panel lists active chat names. A visitor is removed automatically when their database connection disconnects. Chat names are reserved case-insensitively in the `chatNames` node; visitors can change their name only to one that is not already reserved. Changing a name releases the previous name.

### Data and security notes

- Firebase web-app config values are public by design; Realtime Database Security Rules protect the data. Never put service-account keys or Admin SDK credentials in this repository.
- The database rules require Firebase authentication, limit chat reads to the latest 60 messages per query, and restrict chat editing, deletion, bans, and moderator assignment to authorized staff. Public chat records contain a display name, not an email address.
- Presence is stored separately for each browser-tab connection. Signed-in users can read the online list, but each account can only write its own presence records. Firebase removes a connection record on disconnect.
- Chat-name reservations are stored at `chatNames/<normalized-name>`. Reservation is atomic, case-insensitive, and tied to the signed-in Firebase account UID. A player can update or release only their own reservation.
- Chat pictures are compressed in the browser, limited to approximately 300 KB, and stored as Base64 in Realtime Database. They do not use Firebase Storage.
- Chat names are saved separately for each account in the current browser's local storage. Firebase Authentication stores the signed-in account session for that browser. Signing out returns the viewer to Data Management.
- Existing history in the old Apps Script spreadsheet is **not automatically copied**. The Firebase chat history remains in the Realtime Database.
- Owners can appoint moderators by account username. Moderators can manage chat messages and user bans; only the owner can appoint or remove moderators.
- The old Cloudflare Worker and Apps Script endpoints are retired.

## Local development

Serve the repository over HTTP(S), rather than opening `menu.html` as a `file://` URL. For local testing, add the local host to Firebase Authentication's authorized domains.


## Accounts, profiles and cloud storage

- Enable **Email/Password** in Firebase Authentication. Regular accounts use private Firebase email-shaped aliases with username and password. The reserved `Garfield` owner account additionally requires an email address and email verification. Password recovery by email is not available for regular alias-based accounts.
- Data Management offers an account form and a per-account cloud backup for this browser's localStorage and IndexedDB. Firebase's own authentication database is excluded from backups.
- The server-storage allowance is 20 MiB per account, and Firebase rules enforce the combined Base64 backup chunks plus profile picture size. Backups are gzip-compressed where the browser supports it and uploaded in small chunks. Backups are saved when the player presses **Save browser data to account**; they are not silently uploaded continuously.
- Profile pictures, descriptions, and the in-game chat notification preference are stored with the account profile.
- **Owner bootstrap:** create the account named `Garfield` using the email address you control in the special email field shown for that username. The address is stored by Firebase Authentication, not copied into public profile data or this repository. Verify the email. Then copy Garfield's Account ID (UID) from Data Management or Firebase Console → Authentication → Users. Set that UID as `ownerUid` in `js/firebase-config.js` and replace `__GARFIELD_UID__` in the Realtime Database rules with the same UID. The rules also require a verified email token for owner privileges. Publish the updated rules. Never assign owner status based only on the public username.
- The owner can then assign moderators using account usernames. Owner and moderator roles are checked by database rules, not just by hidden UI controls.
