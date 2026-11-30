/*
 * Firebase adapter for the GitHub Pages edition.
 * Chat messages and compressed pictures are stored in Firebase Realtime Database.
 * Visitors receive an anonymous Firebase Auth session and choose a chat display name.
 */
(function () {
  'use strict';

  var CONFIG = window.HV_FIREBASE_CONFIG || {};
  var CHAT_PATH = 'chatMessages';
  var IMAGE_PATH = 'chatImages';
  var PRESENCE_PATH = 'presence';
  var CHAT_NAMES_PATH = 'chatNames';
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
      return new Error('Anonymous sign-in is not enabled. Enable Anonymous in Firebase Authentication > Sign-in method.');
    }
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
          var current = auth.currentUser;
          var session = current && current.isAnonymous
            ? Promise.resolve()
            : (current ? auth.signOut() : Promise.resolve()).then(function () {
                return auth.signInAnonymously();
              });
          session.then(function () {
            resolve({ auth: auth, db: db });
          }).catch(reject);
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
    if (!user) throw new Error('Chat is connecting. Please try again in a moment.');
    return user;
  }

  function profileOf(user) {
    return {
      email: '',
      name: '',
      photoURL: '',
      role: 'user',
      signedIn: !!user
    };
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
        byUser[userSnapshot.key] = { n: latest.name, e: '', g: latest.game, r: '' };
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
    var user = authenticatedUser(ctx);
    username = cleanText(username, 20);
    message = cleanText(message, 300);

    if (!username) return Promise.reject(new Error('Choose a chat name first.'));
    if (!message) return Promise.reject(new Error('Write a message first.'));
    if (!allowImageToken && /^\[\[i:[a-z0-9]{10,16}\]\]$/i.test(message)) {
      return Promise.reject(new Error('Pictures must be sent using the picture button.'));
    }

    return ctx.db.ref(CHAT_NAMES_PATH + '/' + nameKey(username)).once('value').then(function (snapshot) {
      var claim = snapshot.val();
      if (!claim || claim.uid !== user.uid || claim.name !== username) {
        throw new Error('Your chat name is not reserved to this session. Rejoin chat before posting.');
      }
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
    authenticatedUser(ctx);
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

  api.claimChatName = function (name, previousName) {
    return run(function (ctx) { return claimName(ctx, name, previousName || ''); });
  };

  var localPing = api.ping;
  api.ping = function (game, name, knownUpdateSig) {
    return run(function (ctx) {
      return updatePresence(ctx, game, name).then(function () {
        return ctx.db.ref(PRESENCE_PATH).once('value');
      }).then(function (snapshot) {
        var result = typeof localPing === 'function'
          ? localPing.call(api, game, name, knownUpdateSig)
          : {};
        result = result && typeof result === 'object' ? result : {};
        result.online = readPresence(snapshot);
        result.role = 'user';
        return result;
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
