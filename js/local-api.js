/*
 * Browser-only replacement for Google Apps Script calls.
 * Data is stored in this browser profile on this device. It is NOT shared
 * with other visitors and must not be used for secure accounts or moderation.
 */
(function () {
  'use strict';

  var CFG = window.HV_CONFIG || {};
  var KEYS = {
    links: 'hvlocal:saved-links',
    chat: 'hvlocal:chat'
  };
  var CHAT_MAX = 60;
  var CHAT_PAGE = 40;
  var CHAT_KEEP = 300;

  function readJson(key, fallback) {
    try {
      var value = localStorage.getItem(key);
      return value ? JSON.parse(value) : fallback;
    } catch (err) {
      return fallback;
    }
  }

  function writeJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (err) {
      throw new Error('Browser storage is unavailable or full. Check site storage permissions.');
    }
  }

  function cleanText(value, max) {
    return String(value || '').replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
  }

  function hash(value) {
    var h = 5381;
    value = String(value || '');
    for (var i = 0; i < value.length; i++) h = ((h << 5) + h + value.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36) + '.' + value.length;
  }

  function makeId(prefix) {
    var random = '';
    try {
      var bytes = new Uint8Array(8);
      crypto.getRandomValues(bytes);
      random = Array.prototype.map.call(bytes, function (b) {
        return b.toString(16).padStart(2, '0');
      }).join('');
    } catch (err) {
      random = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    }
    return prefix + Date.now().toString(36) + random;
  }

  function validGithubUrl(input) {
    var url = String(input || '').trim();
    return /^https:\/\/github\.com\/[^\/]+\/[^\/]+\/(?:blob|raw)\/[^\/]+\/.+/i.test(url) ||
      /^https:\/\/github\.com\/[^\/]+\/[^\/]+\/tree\/[^\/]+(?:\/.*)?$/i.test(url) ||
      /^https:\/\/raw\.githubusercontent\.com\/[^\/]+\/[^\/]+\/[^\/]+\/.+/i.test(url);
  }

  function getSavedLinks() {
    var featured = Array.isArray(CFG.featured) ? CFG.featured : [];
    var saved = readJson(KEYS.links, []);
    if (!Array.isArray(saved)) saved = [];
    saved.sort(function (a, b) {
      return String(a.name || '').toLowerCase().localeCompare(String(b.name || '').toLowerCase());
    });
    return featured.concat(saved);
  }

  function saveLink(name, url) {
    name = cleanText(name, 60);
    url = String(url || '').trim();
    if (!name) throw new Error('Give the link a name first.');
    if (!validGithubUrl(url)) {
      throw new Error('Use a public GitHub file or folder link over HTTPS.');
    }

    var featured = Array.isArray(CFG.featured) ? CFG.featured : [];
    if (featured.some(function (item) { return String(item.name).toLowerCase() === name.toLowerCase(); })) {
      throw new Error('That name is already used by a featured link. Pick a different name.');
    }

    var saved = readJson(KEYS.links, []);
    if (!Array.isArray(saved)) saved = [];
    var existing = saved.find(function (item) { return String(item.name).toLowerCase() === name.toLowerCase(); });
    if (existing) {
      existing.url = url;
    } else {
      saved.push({ id: makeId('local_'), name: name, url: url, builtin: false });
    }
    writeJson(KEYS.links, saved);
    return getSavedLinks();
  }

  function deleteLink(id) {
    id = String(id || '');
    if (!id || id.indexOf('local_') !== 0) {
      throw new Error('Only links saved in this browser can be deleted.');
    }
    var saved = readJson(KEYS.links, []);
    if (!Array.isArray(saved)) saved = [];
    var next = saved.filter(function (item) { return item.id !== id; });
    if (next.length === saved.length) throw new Error('That saved link no longer exists.');
    writeJson(KEYS.links, next);
    return getSavedLinks();
  }

  function getChatMessages() {
    var messages = readJson(KEYS.chat, []);
    if (!Array.isArray(messages)) messages = [];
    return messages.sort(function (a, b) { return Number(a.id) - Number(b.id); });
  }

  function chatPayload(clientSig) {
    var all = getChatMessages();
    var messages = all.slice(-CHAT_MAX);
    var sig = hash(JSON.stringify(messages));
    var result = { role: 'user', sig: sig, warn: '', more: all.length > CHAT_MAX };
    if (clientSig && clientSig === sig) {
      result.same = true;
    } else {
      result.msgs = messages;
    }
    return result;
  }

  function getUpdates() {
    var updates = Array.isArray(CFG.updates) ? CFG.updates : [];
    return { usig: hash(JSON.stringify(updates)), updates: updates };
  }

  function staffDisabled() {
    throw new Error('Staff controls need a secure server backend. They are unavailable on this static GitHub Pages edition.');
  }

  var api = {
    /* Accounts: no Google identity is available on a static GitHub Pages site. */
    getMe: function () {
      return { email: '', role: 'user' };
    },

    /* Links are saved in this browser only. */
    getSavedLinks: getSavedLinks,
    saveLink: saveLink,
    deleteLink: deleteLink,

    /* This menu's local chat is shared only between tabs using the same browser storage. */
    getChat: function (sig) {
      return chatPayload(sig);
    },
    postChat: function (name, message) {
      name = cleanText(name, 20);
      message = cleanText(message, 300);
      if (!name) throw new Error('Pick a username first.');
      if (!message) return chatPayload('');

      var messages = getChatMessages();
      messages.push({
        id: Date.now() * 1000 + Math.floor(Math.random() * 1000),
        u: name,
        e: '',
        m: message,
        ed: 0,
        r: ''
      });
      writeJson(KEYS.chat, messages.slice(-CHAT_KEEP));
      return chatPayload('');
    },
    getOlderChat: function (beforeId) {
      var older = getChatMessages().filter(function (item) {
        return Number(item.id) < Number(beforeId || 0);
      });
      var page = older.slice(-CHAT_PAGE);
      return { msgs: page, more: older.length > page.length };
    },

    /* Presence and update log are read-only/disabled without a shared server. */
    ping: function (game, name, knownUpdateSig) {
      var state = getUpdates();
      var result = { online: [], role: 'user', usig: state.usig };
      if (knownUpdateSig !== state.usig) result.updates = state.updates;
      return result;
    },
    getUpdates: getUpdates,

    /* No server-side image storage is available in static-only mode. */
    getImages: function (ids) {
      var result = {};
      (Array.isArray(ids) ? ids : []).forEach(function (id) {
        result[String(id)] = '';
      });
      return result;
    },
    archiveImage: function () {
      return { skipped: 'Images are not enabled in local mode.' };
    },
    postImage: function () {
      throw new Error('Image chat requires a server backend.');
    },

    /* Staff operations intentionally fail closed. Do not implement roles in public client-side code. */
    getStaff: staffDisabled,
    setModerator: staffDisabled,
    saveFeatured: staffDisabled,
    deleteFeatured: staffDisabled,
    getBans: function () { return []; },
    banUser: staffDisabled,
    unbanUser: staffDisabled,
    editChatMessage: staffDisabled,
    deleteChatMessage: staffDisabled,
    postUpdate: staffDisabled,
    deleteUpdate: staffDisabled
  };

  window.HV_API = api;
})();
