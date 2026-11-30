/*
 * Firebase adapter for the GitHub Pages edition.
 * Chat messages and compressed pictures are stored in Firebase Realtime Database.
 * Visitors sign in with Google; an existing anonymous session is upgraded when possible.
 */
(function () {
  'use strict';

  var CONFIG = window.HV_FIREBASE_CONFIG || {};
  var CHAT_PATH = 'chatMessages';
  var IMAGE_PATH = 'chatImages';
  var CHAT_MAX = 60;
  var CHAT_PAGE = 40;
  var IMAGE_MAX_BYTES = 300000;
  var IMAGE_ID_RE = /^[a-z0-9]{10,16}$/i;
  var contextPromise = null;
  var serverOffsetPromise = null;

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
      return new Error('Google sign-in is not enabled yet. Enable Google in Firebase Authentication > Sign-in method.');
    }
    if (code === 'auth/unauthorized-domain') {
      return new Error('Firebase rejected this website domain. Add saffronprograms.github.io in Authentication > Settings > Authorized domains.');
    }
    if (code === 'auth/popup-blocked') {
      return new Error('Your browser blocked the Google sign-in popup. Allow popups for this site and try again.');
    }
    if (code === 'auth/popup-closed-by-user') {
      return new Error('Google sign-in was closed before it finished.');
    }
    if (code === 'database/permission-denied') {
      return new Error('Firebase denied the request. Publish the updated Google-account rules from database.rules.json.');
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
        var unsubscribe = auth.onAuthStateChanged(function () {
          unsubscribe();
          resolve({ auth: auth, db: db });
        }, function (err) {
          unsubscribe();
          reject(err);
        });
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

  function signedGoogleUser(ctx) {
    var user = ctx.auth.currentUser;
    if (!user || user.isAnonymous || !user.providerData.some(function (p) { return p.providerId === 'google.com'; })) {
      throw new Error('Sign in with Google before using chat.');
    }
    if (!user.email) throw new Error('Google did not provide an email address. Try another Google account.');
    return user;
  }

  function profileOf(user) {
    if (!user || user.isAnonymous) {
      return { email: '', name: '', photoURL: '', role: 'user', signedIn: false };
    }
    var email = String(user.email || '');
    var baseName = user.displayName || 'Google user';
    var name = cleanText(baseName, 20);
    return {
      email: email,
      name: name || 'Google user',
      photoURL: user.photoURL || '',
      role: 'user',
      signedIn: user.providerData.some(function (p) { return p.providerId === 'google.com'; })
    };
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
    return id && username ? { id: id, u: username, e: email, m: message, ed: row.ed ? 1 : 0, r: '' } : null;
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
    var user = signedGoogleUser(ctx);
    username = cleanText(user.displayName || (user.email || '').split('@')[0] || username, 20);
    message = cleanText(message, 300);

    if (!username) return Promise.reject(new Error('Your Google account needs a display name or email address.'));
    if (!message) return Promise.reject(new Error('Write a message first.'));
    if (!allowImageToken && /^\[\[i:[a-z0-9]{10,16}\]\]$/i.test(message)) {
      return Promise.reject(new Error('Pictures must be sent using the picture button.'));
    }

    return serverTime(ctx.db).then(function (id) {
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
    signedGoogleUser(ctx);
    return ctx.db.ref(CHAT_PATH).orderByChild('id').limitToLast(CHAT_MAX).once('value').then(function (snapshot) {
      var messages = readMessages(snapshot);
      var sig = messageSignature(messages);
      var more = messages.length >= 20;
      if (signature && signature === sig) return { role: 'user', sig: sig, more: more, same: true, warn: '' };
      return { role: 'user', sig: sig, more: more, msgs: messages, warn: '' };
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
    return run(function (ctx) { return profileOf(ctx.auth.currentUser); });
  };

  api.signInWithGoogle = function () {
    // Start the popup synchronously from the button click to avoid browser popup blockers.
    try {
      var issue = configError();
      if (issue) throw issue;
      if (!window.firebase) throw new Error('The Firebase SDK did not load. Reload the page and try again.');
      var app = firebase.apps.length ? firebase.app() : firebase.initializeApp(CONFIG);
      var auth = app.auth();
      var provider = new firebase.auth.GoogleAuthProvider();
      provider.addScope('profile');
      provider.addScope('email');
      provider.setCustomParameters({ prompt: 'select_account' });

      var current = auth.currentUser;
      var signIn = current && current.isAnonymous
        ? current.linkWithPopup(provider).catch(function (err) {
            if (err && err.code === 'auth/credential-already-in-use') {
              return auth.signInWithPopup(provider);
            }
            throw err;
          })
        : auth.signInWithPopup(provider);

      return signIn.then(function (credential) { return profileOf(credential.user); })
        .catch(function (err) { throw friendlyError(err); });
    } catch (err) {
      return Promise.reject(friendlyError(err));
    }
  };

  api.signOut = function () {
    return run(function (ctx) { return ctx.auth.signOut().then(function () { return { ok: true }; }); });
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
      signedGoogleUser(ctx);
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
      var user = signedGoogleUser(ctx);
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
      signedGoogleUser(ctx);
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
