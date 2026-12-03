/*
 * Firebase adapter for the GitHub Pages edition.
 * Chat messages and compressed pictures are stored in Firebase Realtime Database.
 * Players sign in with a username and password and choose a separate chat display name.
 */
(function () {
  'use strict';

  var CONFIG = window.HV_FIREBASE_CONFIG || {};
  var SITE_CONFIG = window.HV_CONFIG || {};
  var CHAT_PATH = 'chatMessages';
  var IMAGE_PATH = 'chatImages';
  var PRESENCE_PATH = 'presence';
  var CHAT_NAMES_PATH = 'chatNames';
  var PROFILES_PATH = 'profiles';
  var ACCOUNT_NAMES_PATH = 'accountNames';
  var ROLES_PATH = 'roles';
  var USER_DATA_PATH = 'userData';
  var BANS_PATH = 'bans';
  var FEATURED_PATH = 'featuredLinks';
  var UPDATES_PATH = 'siteUpdates';
  var OWNER_UID = String(CONFIG.ownerUid || '');
  var ownerUidPromise = null;
  var USER_DATA_LIMIT = 20 * 1024 * 1024;
  var MAX_BACKUP_CHUNKS = 78;
  var MAX_BACKUP_CHUNK_CHARS = 262144;
  var CHAT_MAX = 60;
  var CHAT_PAGE = 40;
  var IMAGE_MAX_BYTES = 300000;
  var IMAGE_ID_RE = /^[a-z0-9]{10,16}$/i;
  var contextPromise = null;
  var serverOffsetPromise = null;
  var presenceSession = null;

  function cleanText(value, max) {
    return String(value || '').replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
  }

  function configError() {
    var required = ['apiKey', 'authDomain', 'databaseURL', 'projectId', 'appId'];
    var missing = required.filter(function (key) {
      var value = String(CONFIG[key] || '');
      return !value || value.indexOf('YOUR_') >= 0 || value.indexOf('PASTE_') >= 0;
    });
    return missing.length
      ? new Error('Firebase is not configured yet. Add your Firebase web-app values to js/firebase-config.js (missing: ' + missing.join(', ') + ').')
      : null;
  }

  function friendlyError(err) {
    var code = err && err.code ? String(err.code) : '';
    if (code === 'auth/operation-not-allowed') {
      return new Error('Enable Email/Password in Firebase Authentication > Sign-in method.');
    }
    if (code === 'auth/email-already-in-use') return new Error('That username is already registered. Try signing in instead.');
    if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
      return new Error('Incorrect username or password.');
    }
    if (code === 'auth/weak-password') return new Error('Choose a password with at least 8 characters.');
    if (code === 'auth/credential-already-in-use') return new Error('That username already has an account. Sign in with it instead.');
    if (code === 'auth/unauthorized-domain') {
      return new Error('Firebase rejected this website domain. Add saffronprograms.github.io in Authentication > Settings > Authorized domains.');
    }
    if (code === 'database/permission-denied' || /permission_denied|permission denied/i.test(err && err.message || '')) {
      return new Error('Firebase blocked access to chat data. Publish the latest database.rules.json in Firebase Realtime Database → Rules. The presence section must allow authenticated reads, and chatNames must allow each user to claim a name.');
    }
    return new Error(err && err.message ? err.message : 'Firebase request failed. Check the Firebase project settings and try again.');
  }

  function initialize() {
    var issue = configError();
    if (issue) return Promise.reject(issue);
    if (!window.firebase) return Promise.reject(new Error('The Firebase SDK did not load. Check your connection and reload the page.'));

    try {
      var app = firebase.apps.length ? firebase.app() : firebase.initializeApp(CONFIG);
      var auth = app.auth();
      var db = app.database();

      return new Promise(function (resolve, reject) {
        var unsubscribe = null;
        var settled = false;
        function finish(err) {
          if (settled) return;
          settled = true;
          if (unsubscribe) unsubscribe();
          if (err) { reject(err); return; }
          resolve({ auth: auth, db: db });
        }
        unsubscribe = auth.onAuthStateChanged(function () {
          finish();
        }, finish);
      });
    } catch (err) {
      return Promise.reject(err);
    }
  }

  function getContext() {
    if (!contextPromise) {
      contextPromise = initialize().catch(function (err) {
        contextPromise = null;
        throw friendlyError(err);
      });
    }
    return contextPromise;
  }

  function run(operation) {
    return getContext().then(operation).catch(function (err) {
      throw friendlyError(err);
    });
  }

  function authenticatedUser(ctx) {
    var user = ctx.auth.currentUser;
    if (!user || user.isAnonymous) {
      throw new Error('Create an account or sign in first. Open Data Management → Account.');
    }
    return user;
  }

  function cleanUsername(value) {
    var username = String(value || '').trim().toLowerCase();
    if (!/^[a-z0-9_]{3,20}$/.test(username)) {
      throw new Error('Usernames must be 3–20 characters and use only letters, numbers or underscores.');
    }
    return username;
  }

  function accountEmail(username, emailAddress) {
    username = cleanUsername(username);
    // Garfield uses the email entered in the account form. It is stored by Firebase Auth,
    // not copied into the public profile or this public repository.
    if (username === 'garfield') {
      var email = String(emailAddress || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new Error('Enter the email address for the Garfield account.');
      }
      return email;
    }
    // Regular accounts use private Firebase email-shaped aliases.
    return username + '@chatroom-b558b.firebaseapp.com';
  }

  function usernameKey(username) {
    return cleanUsername(username);
  }

  function resolveOwnerUid(ctx) {
    if (OWNER_UID) return Promise.resolve(OWNER_UID);
    if (!ownerUidPromise) {
      ownerUidPromise = ctx.db.ref(ACCOUNT_NAMES_PATH + '/garfield').once('value').then(function (snapshot) {
        OWNER_UID = String(snapshot.val() || '');
        if (!OWNER_UID) ownerUidPromise = null;
        return OWNER_UID;
      }).catch(function () {
        ownerUidPromise = null;
        return '';
      });
    }
    return ownerUidPromise;
  }

  function accountProfile(ctx, user) {
    if (!user || user.isAnonymous) {
      return Promise.resolve({
        uid: '',
        username: '',
        description: '',
        avatarB64: '',
        notifyChat: false,
        emailVerified: false,
        role: 'guest',
        signedIn: false
      });
    }
    return Promise.all([
      ctx.db.ref(PROFILES_PATH + '/' + user.uid).once('value'),
      ctx.db.ref(ROLES_PATH + '/' + user.uid).once('value'),
      resolveOwnerUid(ctx)
    ]).then(function (snaps) {
      var data = snaps[0].val() || {};
      var roleData = snaps[1].val() || {};
      var ownerUid = String(snaps[2] || '');
      var role = user.uid === ownerUid && ownerUid && user.emailVerified === true ? 'owner' : (roleData.role === 'moderator' ? 'moderator' : 'user');
      return {
        uid: user.uid,
        username: cleanText(data.username, 20),
        description: cleanText(data.description, 160),
        avatarB64: typeof data.avatarB64 === 'string' ? data.avatarB64 : '',
        avatarMime: data.avatarMime || '',
        chatName: cleanText(data.chatName || data.username, 20),
        notifyChat: data.notifyChat === true,
        emailVerified: user.emailVerified === true,
        role: role,
        signedIn: true
      };
    });
  }

  function requireRole(ctx, allowModerator) {
    var user = authenticatedUser(ctx);
    return resolveOwnerUid(ctx).then(function (ownerUid) {
      return ctx.db.ref(ROLES_PATH + '/' + user.uid).once('value').then(function (snapshot) {
        var isOwnerUid = !!(ownerUid && user.uid === ownerUid);
        if (isOwnerUid && user.emailVerified !== true) throw new Error('Verify the Garfield account email before using owner permissions.');
        var role = isOwnerUid ? 'owner' : ((snapshot.val() || {}).role || 'user');
        if (role !== 'owner' && !(allowModerator && role === 'moderator')) {
          throw new Error('You do not have permission to do that.');
        }
        return { user: user, role: role };
      });
    });
  }

  function lookupAccount(ctx, username) {
    username = cleanUsername(username);
    return ctx.db.ref(ACCOUNT_NAMES_PATH + '/' + usernameKey(username)).once('value').then(function (snapshot) {
      var uid = snapshot.val();
      if (!uid) throw new Error('No account was found with that username.');
      return { uid: String(uid), username: username };
    });
  }

  function ensureAccountName(ctx, uid, username) {
    var ref = ctx.db.ref(ACCOUNT_NAMES_PATH + '/' + usernameKey(username));
    return ref.once('value').then(function (snapshot) {
      var existing = snapshot.val();
      if (existing === uid) return false;
      if (existing) throw new Error('That username is already registered. Sign in to the existing account instead.');
      return ref.transaction(function (current) {
        if (current && current !== uid) return;
        return uid;
      }, undefined, false).then(function (result) {
        if (!result.committed) throw new Error('That username is already registered. Sign in to the existing account instead.');
        return true;
      });
    });
  }

  function accountCreate(ctx, username, password, emailAddress) {
    username = cleanUsername(username);
    password = String(password || '');
    if (password.length < 8 || password.length > 128) {
      throw new Error('Passwords must be at least 8 characters long.');
    }
    var auth = ctx.auth;
    var resolvedEmail = accountEmail(username, emailAddress);
    var credential = firebase.auth.EmailAuthProvider.credential(resolvedEmail, password);
    var current = auth.currentUser;
    var create = current && current.isAnonymous
      ? current.linkWithCredential(credential)
      : auth.createUserWithEmailAndPassword(resolvedEmail, password);

    return create.then(function (result) {
      var user = result.user;
      var claimedName = false;
      return ensureAccountName(ctx, user.uid, username).then(function (createdClaim) {
        claimedName = createdClaim === true;
        return ctx.db.ref(PROFILES_PATH + '/' + user.uid).update({
          username: username,
          description: '',
          avatarB64: '',
          avatarMime: '',
          notifyChat: false,
          chatName: username,
          createdAt: firebase.database.ServerValue.TIMESTAMP
        });
      }).then(function () {
        return accountProfile(ctx, user).then(function (profile) {
          if (username !== 'garfield' || user.emailVerified === true) return profile;
          return user.sendEmailVerification().then(function () {
            profile.verificationSent = true;
            return profile;
          }).catch(function () {
            profile.verificationSent = false;
            return profile;
          });
        });
      }).catch(function (err) {
        var cleanupIndex = Promise.resolve();
        if (claimedName) {
          cleanupIndex = ctx.db.ref(ACCOUNT_NAMES_PATH + '/' + usernameKey(username)).once('value').then(function (snapshot) {
            if (snapshot.val() === user.uid) return snapshot.ref.remove();
          }).catch(function () {});
        }
        return cleanupIndex.then(function () {
          if (user && user.isAnonymous === false) return user.delete().catch(function () {});
        }).then(function () { throw err; });
      });
    });
  }

  function accountSignIn(ctx, username, password, emailAddress) {
    username = cleanUsername(username);
    password = String(password || '');
    if (!password) throw new Error('Enter your password.');
    var email = accountEmail(username, emailAddress);
    return ctx.auth.signInWithEmailAndPassword(email, password).then(function (result) {
      var user = result.user;
      if (username !== 'garfield') return accountProfile(ctx, user);
      return ensureAccountName(ctx, user.uid, username).then(function () {
        var profileRef = ctx.db.ref(PROFILES_PATH + '/' + user.uid);
        return profileRef.once('value').then(function (snapshot) {
          var profile = snapshot.val();
          if (profile && profile.username) return accountProfile(ctx, user);
          return profileRef.update({
            username: username,
            description: '',
            avatarB64: '',
            avatarMime: '',
            notifyChat: false,
            chatName: username,
            createdAt: firebase.database.ServerValue.TIMESTAMP
          }).then(function () {
            if (user.emailVerified) return accountProfile(ctx, user);
            return user.sendEmailVerification().catch(function () {}).then(function () {
              return accountProfile(ctx, user);
            });
          });
        });
      });
    }).catch(function (err) {
      // Upgrade older Garfield accounts that were created before the email field existed.
      if (username !== 'garfield' || !err || (err.code !== 'auth/user-not-found' && err.code !== 'auth/invalid-credential')) {
        throw err;
      }
      var legacyEmail = username + '@chatroom-b558b.firebaseapp.com';
      return ctx.auth.signInWithEmailAndPassword(legacyEmail, password).then(function (result) {
        var user = result.user;
        return user.updateEmail(email).then(function () {
          return user.sendEmailVerification();
        }).then(function () {
          return accountProfile(ctx, user);
        }).catch(function (migrationError) {
          throw new Error('The older Garfield account signed in, but its email could not be updated. ' + (migrationError.message || 'Try again or contact the project owner.'));
        });
      });
    });
  }

  function userDataRef(ctx) {
    return ctx.db.ref(USER_DATA_PATH + '/' + authenticatedUser(ctx).uid);
  }

  function nameKey(name) {
    // Lowercase encoding makes matching case-insensitive and keeps Firebase path keys safe.
    return encodeURIComponent(cleanText(name, 20).toLowerCase()).replace(/\./g, '%2E');
  }

  function claimName(ctx, name, previousName) {
    var user = authenticatedUser(ctx);
    name = cleanText(name, 20);
    previousName = cleanText(previousName, 20);
    if (!name) return Promise.reject(new Error('Enter a chat name first.'));

    var nextKey = nameKey(name);
    var nextRef = ctx.db.ref(CHAT_NAMES_PATH + '/' + nextKey);
    return nextRef.transaction(function (current) {
      if (current && current.uid !== user.uid) return;
      return { uid: user.uid, name: name };
    }, undefined, false).then(function (result) {
      if (!result.committed) {
        throw new Error('That chat name is already taken. Please choose another.');
      }

      var previousKey = previousName ? nameKey(previousName) : '';
      if (!previousKey || previousKey === nextKey) return { name: name };

      var previousRef = ctx.db.ref(CHAT_NAMES_PATH + '/' + previousKey);
      return previousRef.once('value').then(function (snapshot) {
        var existing = snapshot.val();
        if (!existing || existing.uid !== user.uid) return { name: name };
        return previousRef.remove().then(function () { return { name: name }; });
      }).catch(function (err) {
        // Roll back the new reservation if the old reservation could not be released.
        return nextRef.once('value').then(function (snapshot) {
          var current = snapshot.val();
          if (current && current.uid === user.uid) return nextRef.remove();
        }).catch(function () {}).then(function () { throw err; });
      });
    });
  }

  // Each tab owns a separate presence connection. Firebase removes that connection
  // automatically after the tab/browser loses its database connection.
  function updatePresence(ctx, game, name) {
    var user = authenticatedUser(ctx);
    name = cleanText(name, 20);
    game = cleanText(game, 80);
    if (!name) return Promise.resolve();

    return ctx.db.ref(CHAT_NAMES_PATH + '/' + nameKey(name)).once('value').then(function (snapshot) {
      var claim = snapshot.val();
      if (!claim || claim.uid !== user.uid || claim.name !== name) {
        throw new Error('Your chat name is not reserved to this session. Rejoin chat or choose another name.');
      }
      return publishPresence(ctx, user, game, name);
    });
  }

  function publishPresence(ctx, user, game, name) {
    var session = presenceSession;
    if (!session || session.uid !== user.uid) {
      var connectionRef = ctx.db.ref('.info/connected');
      var presenceRef = ctx.db.ref(PRESENCE_PATH + '/' + user.uid).push();
      session = {
        uid: user.uid,
        ref: presenceRef,
        name: name,
        game: game,
        connected: false,
        readyDone: false,
        readyResolve: null,
        ready: null,
        listener: null
      };
      session.ready = new Promise(function (resolve) {
        session.readyResolve = resolve;
      });
      presenceSession = session;

      session.listener = connectionRef.on('value', function (snapshot) {
        if (snapshot.val() !== true) {
          session.connected = false;
          return;
        }
        if (session.connected) return;
        session.connected = true;
        session.ref.onDisconnect().remove().then(function () {
          return session.ref.set({
            name: session.name,
            nameKey: nameKey(session.name),
            game: session.game,
            lastChanged: firebase.database.ServerValue.TIMESTAMP
          });
        }).then(function () {
          if (!session.readyDone) {
            session.readyDone = true;
            session.readyResolve();
          }
        }).catch(function (err) {
          console.warn('Could not publish online presence:', err);
          if (!session.readyDone) {
            session.readyDone = true;
            session.readyResolve();
          }
        });
      }, function (err) {
        console.warn('Could not monitor Firebase connection:', err);
        if (!session.readyDone) {
          session.readyDone = true;
          session.readyResolve();
        }
      });
    }

    var changed = session.name !== name || session.game !== game;
    session.name = name;
    session.game = game;
    if (session.connected && changed) {
      return session.ref.update({
        name: name,
        nameKey: nameKey(name),
        game: game,
        lastChanged: firebase.database.ServerValue.TIMESTAMP
      }).catch(function (err) {
        console.warn('Could not update online presence:', err);
      });
    }
    return session.ready;
  }

  function readPresence(snapshot) {
    var byUser = {};
    snapshot.forEach(function (userSnapshot) {
      var latest = null;
      userSnapshot.forEach(function (connectionSnapshot) {
        var value = connectionSnapshot.val() || {};
        var name = cleanText(value.name, 20);
        if (!name) return;
        var time = Number(value.lastChanged) || 0;
        if (!latest || time >= latest.time) {
          latest = { name: name, game: cleanText(value.game, 80), time: time };
        }
      });
      if (latest) {
        byUser[userSnapshot.key] = { uid: userSnapshot.key, n: latest.name, e: '', g: latest.game, r: '' };
      }
    });
    return Object.keys(byUser).map(function (uid) { return byUser[uid]; })
      .sort(function (a, b) { return a.n.toLowerCase().localeCompare(b.n.toLowerCase()); });
  }

  function serverTime(db) {
    if (!serverOffsetPromise) {
      serverOffsetPromise = db.ref('.info/serverTimeOffset').once('value').then(function (snapshot) {
        return Number(snapshot.val()) || 0;
      }).catch(function () { return 0; });
    }
    return serverOffsetPromise.then(function (offset) { return Date.now() + offset + Math.random(); });
  }

  function hashString(value) {
    var h = 5381;
    value = String(value || '');
    for (var i = 0; i < value.length; i++) h = ((h << 5) + h + value.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36) + '.' + value.length;
  }

  function normalizeMessage(row) {
    var id = Number(row && row.id) || 0;
    var username = cleanText(row && row.u, 20);
    var email = ''; // Never expose account email addresses in public chat messages.
    var message = String(row && row.m || '').slice(0, 300);
    return id && username ? { id: id, uid: String(row && row.uid || ''), u: username, e: email, m: message, ed: row.ed ? 1 : 0, r: '' } : null;
  }

  function readMessages(snapshot) {
    var messages = [];
    snapshot.forEach(function (child) {
      var message = normalizeMessage(child.val());
      if (message) messages.push(message);
    });
    messages.sort(function (a, b) { return a.id - b.id; });
    return messages;
  }

  function messageSignature(messages) {
    return hashString(messages.map(function (m) {
      return m.id + (m.ed ? '*' : '') + m.u + '\u0001' + m.m + '\u0001' + m.e;
    }).join('\u0002'));
  }

  function appendMessage(ctx, username, message, allowImageToken) {
    var user = authenticatedUser(ctx);
    username = cleanText(username, 20);
    message = cleanText(message, 300);

    if (!username) return Promise.reject(new Error('Choose a chat name first.'));
    if (!message) return Promise.reject(new Error('Write a message first.'));
    if (!allowImageToken && /^\[\[i:[a-z0-9]{10,16}\]\]$/i.test(message)) {
      return Promise.reject(new Error('Pictures must be sent using the picture button.'));
    }

    return Promise.all([
      ctx.db.ref(CHAT_NAMES_PATH + '/' + nameKey(username)).once('value'),
      ctx.db.ref(BANS_PATH + '/' + user.uid).once('value')
    ]).then(function (snaps) {
      var claim = snaps[0].val();
      var ban = snaps[1].val();
      if (!claim || claim.uid !== user.uid || claim.name !== username) {
        throw new Error('Your chat name is not reserved to this account. Rejoin chat before posting.');
      }
      if (ban && (!ban.until || Number(ban.until) > Date.now())) throw new Error('You are banned from chat.');
      return serverTime(ctx.db);
    }).then(function (id) {
      return ctx.db.ref(CHAT_PATH).push().set({
        id: id,
        uid: user.uid,
        u: username,
        e: '',
        m: message,
        ed: 0,
        r: ''
      });
    });
  }

  function getLatestChat(ctx, signature) {
    var user = authenticatedUser(ctx);
    return ctx.db.ref(BANS_PATH + '/' + user.uid).once('value').then(function (banSnapshot) {
      var ban = banSnapshot.val();
      if (ban && (!ban.until || Number(ban.until) > Date.now())) throw new Error('You are banned from chat.');
      return ctx.db.ref(CHAT_PATH).orderByChild('id').limitToLast(CHAT_MAX).once('value');
    }).then(function (snapshot) {
      var messages = readMessages(snapshot);
      var sig = messageSignature(messages);
      var more = messages.length >= 20;
      var result = signature && signature === sig
        ? { role: 'user', sig: sig, more: more, same: true, warn: '' }
        : { role: 'user', sig: sig, more: more, msgs: messages, warn: '' };
      var ids = Array.from(new Set(messages.map(function (m) { return m.uid; }).filter(Boolean)));
      return Promise.all(ids.map(function (uid) {
        return Promise.all([
          ctx.db.ref(PROFILES_PATH + '/' + uid).once('value'),
          ctx.db.ref(ROLES_PATH + '/' + uid).once('value')
        ]).then(function (snaps) {
          var profile = snaps[0].val() || {};
          var roleData = snaps[1].val() || {};
          result.profiles = result.profiles || {};
          result.profiles[uid] = profile;
          messages.forEach(function (message) {
            if (message.uid === uid) {
              message.r = uid === OWNER_UID && OWNER_UID ? 'owner' :
                (roleData.role === 'moderator' ? 'moderator' : '');
            }
          });
        });
      })).then(function () { return result; });
    });
  }

  function sniffImageMime(b64) {
    if (b64.indexOf('iVBORw0KGgo') === 0) return 'image/png';
    if (b64.indexOf('/9j/') === 0) return 'image/jpeg';
    if (b64.indexOf('R0lGODdh') === 0 || b64.indexOf('R0lGODlh') === 0) return 'image/gif';
    return '';
  }

  var api = window.HV_API;
  if (!api) {
    console.error('Firebase adapter could not find window.HV_API.');
    return;
  }

  api.getMe = function () {
    return run(function (ctx) {
      var user = ctx.auth.currentUser;
      var reload = user && !user.isAnonymous
        ? user.reload().then(function () { return user.getIdToken(true); })
        : Promise.resolve();
      return reload.then(function () {
        return accountProfile(ctx, user);
      }).then(function (profile) {
        if (!profile.signedIn || !profile.chatName) return profile;
        return claimName(ctx, profile.chatName, '').then(function () {
          return profile;
        }).catch(function () {
          profile.chatName = '';
          return profile;
        });
      });
    });
  };

  api.registerAccount = function (username, password, emailAddress) {
    return run(function (ctx) { return accountCreate(ctx, username, password, emailAddress); });
  };

  api.signInAccount = function (username, password, emailAddress) {
    return run(function (ctx) { return accountSignIn(ctx, username, password, emailAddress); });
  };

  api.resendOwnerVerification = function () {
    return run(function (ctx) {
      var user = authenticatedUser(ctx);
      return ctx.db.ref(PROFILES_PATH + '/' + user.uid).once('value').then(function (snapshot) {
        var profile = snapshot.val() || {};
        if (String(profile.username || '').toLowerCase() !== 'garfield') {
          throw new Error('Sign in to the Garfield account first.');
        }
        if (user.emailVerified) return { sent: false, verified: true };
        return user.sendEmailVerification().then(function () { return { sent: true, verified: false }; });
      });
    });
  };

  api.signOutAccount = function () {
    return run(function (ctx) {
      var user = ctx.auth.currentUser;
      var session = presenceSession && user && presenceSession.uid === user.uid ? presenceSession : null;
      var cleanup = Promise.resolve();
      if (session) {
        ctx.db.ref('.info/connected').off('value', session.listener);
        cleanup = session.ref.remove().catch(function () {});
        presenceSession = null;
      }
      return cleanup.then(function () {
        return ctx.auth.signOut();
      }).then(function () { return { ok: true }; });
    });
  };

  api.updateProfile = function (description, avatarB64) {
    return run(function (ctx) {
      var user = authenticatedUser(ctx);
      description = cleanText(description, 160);
      avatarB64 = avatarB64 === null || avatarB64 === undefined ? null : String(avatarB64);
      if (avatarB64 !== null && avatarB64.length > 200000) {
        throw new Error('Profile pictures must be under 150 KB.');
      }
      var update = { description: description };
      if (avatarB64 !== null) {
        if (avatarB64 && !/^[A-Za-z0-9+/]+={0,2}$/.test(avatarB64)) throw new Error('The profile picture data is invalid.');
        update.avatarB64 = avatarB64;
        update.avatarMime = avatarB64 ? 'image/jpeg' : '';
      }
      return ctx.db.ref(PROFILES_PATH + '/' + user.uid).update(update)
        .then(function () { return accountProfile(ctx, user); });
    });
  };

  api.updateAccountSettings = function (settings) {
    return run(function (ctx) {
      var user = authenticatedUser(ctx);
      settings = settings || {};
      return ctx.db.ref(PROFILES_PATH + '/' + user.uid).update({
        notifyChat: settings.notifyChat === true
      }).then(function () { return accountProfile(ctx, user); });
    });
  };

  api.getStorageUsage = function () {
    return run(function (ctx) {
      var user = authenticatedUser(ctx);
      return Promise.all([
        userDataRef(ctx).child('manifest').once('value'),
        ctx.db.ref(PROFILES_PATH + '/' + user.uid).once('value')
      ]).then(function (snaps) {
        var manifest = snaps[0].val() || {};
        var profile = snaps[1].val() || {};
        var backupBytes = Math.max(0, Number(manifest.encodedBytes) || 0);
        var avatarBytes = String(profile.avatarB64 || '').length;
        var used = backupBytes + avatarBytes;
        return {
          used: used,
          backupBytes: backupBytes,
          avatarBytes: avatarBytes,
          limit: USER_DATA_LIMIT,
          percent: Math.min(100, used / USER_DATA_LIMIT * 100),
          updatedAt: Number(manifest.updatedAt) || 0,
          hasBackup: !!manifest.count
        };
      });
    });
  };

  api.saveCloudBackup = function (chunks, meta) {
    return run(function (ctx) {
      var user = authenticatedUser(ctx);
      if (!Array.isArray(chunks) || !chunks.length || chunks.length > MAX_BACKUP_CHUNKS) {
        throw new Error('This backup is larger than your 20 MB account storage allowance.');
      }
      var encodedBytes = 0;
      chunks.forEach(function (chunk) {
        if (typeof chunk !== 'string' || !chunk.length || chunk.length > MAX_BACKUP_CHUNK_CHARS ||
            !/^[A-Za-z0-9+/]+={0,2}$/.test(chunk)) {
          throw new Error('A backup chunk is invalid or too large.');
        }
        encodedBytes += chunk.length;
      });
      return Promise.all([
        userDataRef(ctx).child('manifest').once('value'),
        ctx.db.ref(PROFILES_PATH + '/' + user.uid + '/avatarB64').once('value')
      ]).then(function (snaps) {
        var old = snaps[0].val() || {};
        var avatarBytes = String(snaps[1].val() || '').length;
        if (encodedBytes + avatarBytes > USER_DATA_LIMIT) {
          throw new Error('This backup would exceed your 20 MB account storage allowance. Remove some browser data and try again.');
        }
        var chunksRef = userDataRef(ctx).child('chunks');
        return (async function () {
          for (var i = 0; i < chunks.length; i++) {
            var key = String(i).padStart(2, '0');
            await chunksRef.child(key).set(chunks[i]);
          }
          for (var j = chunks.length; j < Math.min(MAX_BACKUP_CHUNKS, Number(old.count) || 0); j++) {
            await chunksRef.child(String(j).padStart(2, '0')).remove();
          }
          var manifest = {
            count: chunks.length,
            encodedBytes: encodedBytes,
            originalBytes: Math.max(0, Number(meta && meta.originalBytes) || 0),
            compressed: !!(meta && meta.compressed),
            updatedAt: Date.now(),
            format: 'html-viewer-data'
          };
          await userDataRef(ctx).child('manifest').set(manifest);
          return manifest;
        })();
      });
    });
  };

  api.getCloudBackup = function () {
    return run(function (ctx) {
      authenticatedUser(ctx);
      return userDataRef(ctx).once('value').then(function (snapshot) {
        var data = snapshot.val() || {};
        var manifest = data.manifest || {};
        if (!manifest.count) throw new Error('You do not have a cloud backup yet.');
        var chunks = [];
        for (var i = 0; i < Number(manifest.count); i++) {
          var value = data.chunks && data.chunks[String(i).padStart(2, '0')];
          if (typeof value !== 'string') throw new Error('The cloud backup is incomplete. Save a new backup first.');
          chunks.push(value);
        }
        return { manifest: manifest, chunks: chunks };
      });
    });
  };

  api.listenChatNotifications = function (callback) {
    return run(function (ctx) {
      authenticatedUser(ctx);
      if (typeof callback !== 'function') throw new Error('A notification callback is required.');
      var ref = ctx.db.ref(CHAT_PATH).orderByChild('id').limitToLast(CHAT_MAX);
      return ref.once('value').then(function (snapshot) {
        var lastId = 0;
        snapshot.forEach(function (child) { lastId = Math.max(lastId, Number(child.child('id').val()) || 0); });
        var handler = function (child) {
          var message = normalizeMessage(child.val());
          if (!message || message.id <= lastId) return;
          lastId = message.id;
          callback(message);
        };
        ref.on('child_added', handler);
        return function () { ref.off('child_added', handler); };
      });
    });
  };

  api.claimChatName = function (name, previousName) {
    return run(function (ctx) {
      var user = authenticatedUser(ctx);
      return claimName(ctx, name, previousName || '').then(function (result) {
        return ctx.db.ref(PROFILES_PATH + '/' + user.uid).update({ chatName: cleanText(name, 20) })
          .then(function () { return result; });
      });
    });
  };

  api.getStaff = function () {
    return run(function (ctx) {
      return requireRole(ctx, false).then(function () {
        return Promise.all([
          ctx.db.ref(ROLES_PATH).once('value'),
          OWNER_UID
            ? Promise.resolve(OWNER_UID)
            : ctx.db.ref(ACCOUNT_NAMES_PATH + '/garfield').once('value').then(function (snapshot) { return String(snapshot.val() || ''); })
        ]);
      }).then(function (snaps) {
        var roles = snaps[0].val() || {};
        var ownerUid = String(snaps[1] || '');
        var profilePromise = ownerUid
          ? ctx.db.ref(PROFILES_PATH + '/' + ownerUid).once('value')
          : Promise.resolve(null);
        return profilePromise.then(function (profileSnapshot) {
          var ownerProfile = profileSnapshot && profileSnapshot.val() || {};
          var moderators = Object.keys(roles).filter(function (uid) {
            return roles[uid] && roles[uid].role === 'moderator';
          }).map(function (uid) { return cleanText(roles[uid].username, 20) || uid; });
          return { owners: [cleanText(ownerProfile.username, 20) || 'Garfield'], moderators: moderators };
        });
      });
    });
  };

  api.setModerator = function (username, enabled) {
    return run(function (ctx) {
      return requireRole(ctx, false).then(function () {
        return lookupAccount(ctx, username);
      }).then(function (account) {
        if (account.uid === OWNER_UID || account.username === 'garfield') throw new Error('The owner cannot be changed into a moderator.');
        var ref = ctx.db.ref(ROLES_PATH + '/' + account.uid);
        return (enabled
          ? ref.set({ role: 'moderator', username: account.username })
          : ref.remove()
        ).then(function () { return api.getStaff(); });
      });
    });
  };

  api.getBans = function () {
    return run(function (ctx) {
      return requireRole(ctx, true).then(function () {
        return Promise.all([
          ctx.db.ref(BANS_PATH).once('value'),
          ctx.db.ref(ROLES_PATH).once('value')
        ]);
      }).then(function (snaps) {
        var bans = snaps[0].val() || {}, roles = snaps[1].val() || {};
        var active = Object.keys(bans).filter(function (uid) {
          var until = Number((bans[uid] || {}).until) || 0;
          return !until || until > Date.now();
        });
        return Promise.all(active.map(function (uid) {
          var ban = bans[uid] || {};
          return ctx.db.ref(PROFILES_PATH + '/' + String(ban.by || '')).once('value').then(function (bySnap) {
            return {
              uid: uid,
              e: cleanText(ban.username, 20) || uid,
              until: Number(ban.until) || 0,
              by: cleanText((bySnap.val() || {}).username, 20),
              role: uid === OWNER_UID || String(ban.username || '').toLowerCase() === 'garfield' ? 'owner' : ((roles[uid] || {}).role || 'user')
            };
          });
        }));
      });
    });
  };

  api.banUser = function (username, minutes) {
    return run(function (ctx) {
      minutes = Number(minutes);
      if (!isFinite(minutes) || minutes < 0) throw new Error('Choose a valid ban duration.');
      return requireRole(ctx, true).then(function (actor) {
        return lookupAccount(ctx, username).then(function (target) {
          return ctx.db.ref(ROLES_PATH + '/' + target.uid).once('value').then(function (roleSnap) {
            var targetRole = target.uid === OWNER_UID || target.username === 'garfield' ? 'owner' : ((roleSnap.val() || {}).role || 'user');
            if (targetRole === 'owner') throw new Error('The owner cannot be banned.');
            if (actor.role === 'moderator' && targetRole === 'moderator') throw new Error('Moderators cannot ban other moderators.');
            var until = minutes === 0 ? 0 : Date.now() + minutes * 60000;
            return ctx.db.ref(BANS_PATH + '/' + target.uid).set({
              username: target.username,
              until: until,
              by: actor.user.uid
            }).then(function () { return api.getBans(); });
          });
        });
      });
    });
  };

  api.unbanUser = function (username) {
    return run(function (ctx) {
      return requireRole(ctx, true).then(function () {
        return lookupAccount(ctx, username);
      }).then(function (target) {
        return ctx.db.ref(BANS_PATH + '/' + target.uid).remove().then(function () { return api.getBans(); });
      });
    });
  };

  api.editChatMessage = function (id, message) {
    return run(function (ctx) {
      return requireRole(ctx, true).then(function () {
        message = cleanText(message, 300);
        if (!message) throw new Error('A message cannot be empty.');
        return ctx.db.ref(CHAT_PATH).orderByChild('id').equalTo(Number(id)).limitToFirst(1).once('value');
      }).then(function (snapshot) {
        var target = null;
        snapshot.forEach(function (child) { target = child.ref; });
        if (!target) throw new Error('That chat message no longer exists.');
        return target.update({ m: message, ed: 1 }).then(function () { return getLatestChat(ctx, ''); });
      });
    });
  };

  api.deleteChatMessage = function (id) {
    return run(function (ctx) {
      return requireRole(ctx, true).then(function () {
        return ctx.db.ref(CHAT_PATH).orderByChild('id').equalTo(Number(id)).once('value');
      }).then(function (snapshot) {
        var tasks = [];
        snapshot.forEach(function (child) { tasks.push(child.ref.remove()); });
        if (!tasks.length) throw new Error('That chat message no longer exists.');
        return Promise.all(tasks).then(function () { return getLatestChat(ctx, ''); });
      });
    });
  };

  var localGetSavedLinks = api.getSavedLinks;
  api.getSavedLinks = function () {
    return run(function (ctx) {
      var localLinks = typeof localGetSavedLinks === 'function' ? localGetSavedLinks() : [];
      var user = ctx.auth.currentUser;
      if (!user || user.isAnonymous) return localLinks;
      return ctx.db.ref(FEATURED_PATH).once('value').then(function (snapshot) {
        var remote = [];
        snapshot.forEach(function (child) {
          var item = child.val() || {};
          if (item.name && item.url) {
            remote.push({ id: child.key, name: cleanText(item.name, 60), url: String(item.url), builtin: true, remote: true });
          }
        });
        return localLinks.concat(remote);
      });
    });
  };

  api.saveFeatured = function (id, name, url) {
    return run(function (ctx) {
      return requireRole(ctx, true).then(function () {
        name = cleanText(name, 60);
        url = String(url || '').trim();
        var valid = /^https:\/\/github\.com\/[^/]+\/[^/]+\/(?:blob|raw)\/[^/]+\/.+$/i.test(url) ||
          /^https:\/\/github\.com\/[^/]+\/[^/]+\/tree\/[^/]+(?:\/.*)?$/i.test(url) ||
          /^https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/[^/]+\/.+$/i.test(url);
        if (!name) throw new Error('Give the featured entry a name first.');
        if (!valid) throw new Error('Use a public GitHub file or folder link over HTTPS.');
        var staticLinks = Array.isArray(SITE_CONFIG.featured) ? SITE_CONFIG.featured : [];
        if (staticLinks.some(function (item) { return String(item.name).toLowerCase() === name.toLowerCase(); })) {
          throw new Error('That name is reserved by a built-in featured link.');
        }
        return ctx.db.ref(FEATURED_PATH).once('value').then(function (snapshot) {
          var duplicate = false;
          snapshot.forEach(function (child) {
            var item = child.val() || {};
            if (child.key !== String(id || '') && String(item.name || '').toLowerCase() === name.toLowerCase()) duplicate = true;
          });
          if (duplicate) throw new Error('A featured link with that name already exists.');
          var ref = id ? ctx.db.ref(FEATURED_PATH + '/' + id) : ctx.db.ref(FEATURED_PATH).push();
          return ref.set({ id: ref.key, name: name, url: url }).then(function () { return api.getSavedLinks(); });
        });
      });
    });
  };

  api.deleteFeatured = function (id) {
    return run(function (ctx) {
      return requireRole(ctx, true).then(function () {
        if (!id) throw new Error('Choose a featured link first.');
        return ctx.db.ref(FEATURED_PATH + '/' + id).remove().then(function () { return api.getSavedLinks(); });
      });
    });
  };

  var localGetUpdates = api.getUpdates;
  api.getUpdates = function () {
    return run(function (ctx) {
      var local = typeof localGetUpdates === 'function' ? localGetUpdates() : { updates: [], usig: '' };
      var staticUpdates = (local.updates || []).map(function (item) {
        return Object.assign({}, item, { builtin: true });
      });
      var user = ctx.auth.currentUser;
      if (!user || user.isAnonymous) {
        var localSig = hashString(JSON.stringify(staticUpdates));
        return { usig: localSig, updates: staticUpdates };
      }
      return ctx.db.ref(UPDATES_PATH).once('value').then(function (snapshot) {
        var remote = [];
        snapshot.forEach(function (child) {
          var item = child.val() || {};
          if (item.text) remote.push({ id: child.key, t: Number(item.t) || 0, text: cleanText(item.text, 200), builtin: false });
        });
        var updates = staticUpdates.concat(remote).sort(function (x, y) { return y.t - x.t; });
        return { usig: hashString(JSON.stringify(updates)), updates: updates };
      });
    });
  };

  api.postUpdate = function (text) {
    return run(function (ctx) {
      text = cleanText(text, 200);
      if (!text) throw new Error('Write an update first.');
      return requireRole(ctx, true).then(function () {
        var ref = ctx.db.ref(UPDATES_PATH).push();
        return ref.set({ id: ref.key, t: firebase.database.ServerValue.TIMESTAMP, text: text })
          .then(function () { return api.getUpdates(); });
      });
    });
  };

  api.deleteUpdate = function (id) {
    return run(function (ctx) {
      return requireRole(ctx, true).then(function () {
        return ctx.db.ref(UPDATES_PATH + '/' + id).remove().then(function () { return api.getUpdates(); });
      });
    });
  };

  api.getPeople = function () {
    return run(function (ctx) {
      authenticatedUser(ctx);
      return Promise.all([
        ctx.db.ref(PROFILES_PATH).once('value'),
        ctx.db.ref(PRESENCE_PATH).once('value'),
        ctx.db.ref(ROLES_PATH).once('value'),
        resolveOwnerUid(ctx)
      ]).then(function (snaps) {
        var profiles = snaps[0].val() || {};
        var presence = readPresence(snaps[1]);
        var roles = snaps[2].val() || {};
        var onlineByUid = {};
        presence.forEach(function (person) { onlineByUid[person.uid] = person; });
        var people = Object.keys(profiles).map(function (uid) {
          var profile = profiles[uid] || {};
          var username = cleanText(profile.username, 20);
          if (!username) return null;
          var online = onlineByUid[uid];
          var roleData = roles[uid] || {};
          return {
            username: username,
            description: cleanText(profile.description, 160),
            avatarB64: typeof profile.avatarB64 === 'string' ? profile.avatarB64 : '',
            avatarMime: profile.avatarMime || '',
            online: !!online,
            game: online ? cleanText(online.g, 80) : '',
            role: uid === OWNER_UID ? 'owner' : (roleData.role === 'moderator' ? 'moderator' : '')
          };
        }).filter(Boolean);
        people.sort(function (a, b) {
          if (a.online !== b.online) return a.online ? -1 : 1;
          return a.username.toLowerCase().localeCompare(b.username.toLowerCase());
        });
        return { people: people };
      });
    });
  };

  api.ping = function (game, name, knownUpdateSig) {
    return run(function (ctx) {
      return updatePresence(ctx, game, name).then(function () {
        return Promise.all([
          ctx.db.ref(PRESENCE_PATH).once('value'),
          api.getUpdates()
        ]);
      }).then(function (results) {
        var result = results[1] || {};
        var online = readPresence(results[0]);
        return Promise.all(online.map(function (person) {
          return ctx.db.ref(PROFILES_PATH + '/' + person.uid + '/username').once('value').then(function (profileName) {
            return { n: cleanText(profileName.val(), 20) || 'Member', e: '', g: person.g, r: '' };
          });
        })).then(function (people) {
          result.online = people.sort(function (a, b) { return a.n.toLowerCase().localeCompare(b.n.toLowerCase()); });
          result.role = 'user';
          return result;
        });
      });
    });
  };

  api.getChat = function (signature) {
    return run(function (ctx) { return getLatestChat(ctx, signature || ''); });
  };

  api.postChat = function (name, message) {
    return run(function (ctx) {
      return appendMessage(ctx, name, message, false).then(function () { return getLatestChat(ctx, ''); });
    });
  };

  api.getOlderChat = function (beforeId) {
    return run(function (ctx) {
      authenticatedUser(ctx);
      var before = Number(beforeId) || 0;
      if (!before) return { msgs: [], more: false };
      return ctx.db.ref(CHAT_PATH).orderByChild('id').endAt(before).limitToLast(CHAT_PAGE + 2).once('value').then(function (snapshot) {
        var older = readMessages(snapshot).filter(function (message) { return message.id < before; });
        return { msgs: older.slice(-CHAT_PAGE), more: older.length > CHAT_PAGE };
      });
    });
  };

  api.postImage = function (name, id, b64) {
    return run(function (ctx) {
      var user = authenticatedUser(ctx);
      id = String(id || '');
      b64 = String(b64 || '');
      if (!IMAGE_ID_RE.test(id)) throw new Error('Invalid picture ID. Try again.');
      if (b64.length > Math.ceil(IMAGE_MAX_BYTES / 3) * 4 + 8) {
        throw new Error('That picture is too large. The limit is about 300 KB.');
      }
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new Error('The picture data is invalid.');
      var mime = sniffImageMime(b64);
      if (!mime) throw new Error('Only PNG, JPEG and GIF pictures are supported.');

      var imageRef = ctx.db.ref(IMAGE_PATH + '/' + id);
      return imageRef.set({ uid: user.uid, mime: mime, b64: b64 }).then(function () {
        // The marker is intentionally allowed here; ordinary text messages cannot forge an image marker.
        return appendMessage(ctx, name, '[[i:' + id + ']]', true).catch(function (err) {
          return imageRef.remove().catch(function () {}).then(function () { throw err; });
        });
      }).then(function () { return getLatestChat(ctx, ''); });
    });
  };

  api.getImages = function (ids) {
    return run(function (ctx) {
      authenticatedUser(ctx);
      var wanted = Array.isArray(ids) ? ids.slice(0, 3).map(String).filter(function (id) {
        return IMAGE_ID_RE.test(id);
      }) : [];
      var result = {};
      return Promise.all(wanted.map(function (id) {
        return ctx.db.ref(IMAGE_PATH + '/' + id).once('value').then(function (snapshot) {
          var item = snapshot.val();
          result[id] = item && /^image\/(png|jpeg|gif)$/.test(String(item.mime || '')) && typeof item.b64 === 'string'
            ? 'data:' + item.mime + ';base64,' + item.b64 : '';
        }).catch(function () { result[id] = ''; });
      })).then(function () { return result; });
    });
  };

  api.archiveImage = function () { return Promise.resolve({ ok: true, already: true }); };
})();
