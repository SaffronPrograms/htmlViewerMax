/*
 * GitHub Pages client adapter.
 * Chat and pictures use the Cloudflare Worker configured in backend-config.js.
 * A random ID is generated once per browser installation and saved in localStorage.
 * This is NOT a hardware fingerprint: it does not inspect device properties.
 */
(function () {
  'use strict';

  var CFG = window.HV_CONFIG || {};
  var BACKEND_URL = String(window.HV_BACKEND_URL || '').replace(/\/+$/, '');
  var KEYS = {
    links: 'hvlocal:saved-links',
    username: 'hvm:username',
    device: 'hvm:device-id'
  };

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

  function makeRandomHex(byteCount) {
    var bytes = new Uint8Array(byteCount);
    if (!window.crypto || !window.crypto.getRandomValues) {
      throw new Error('This browser does not support secure random IDs. Please use an up-to-date browser.');
    }
    window.crypto.getRandomValues(bytes);
    return Array.prototype.map.call(bytes, function (b) {
      return b.toString(16).padStart(2, '0');
    }).join('');
  }

  function getDeviceId() {
    var id = '';
    try {
      id = localStorage.getItem(KEYS.device) || '';
    } catch (err) {
      throw new Error('Browser storage is blocked. Enable site storage to join chat.');
    }

    if (!/^[a-f0-9]{32}$/i.test(id)) {
      id = makeRandomHex(16);
      try {
        localStorage.setItem(KEYS.device, id);
      } catch (err) {
        throw new Error('Could not save this browser\'s chat ID. Enable site storage and try again.');
      }
    }
    return id;
  }

  function currentUsername(fallback) {
    var stored = '';
    try {
      stored = localStorage.getItem(KEYS.username) || '';
    } catch (err) {
      /* handled by caller */
    }
    return cleanText(fallback || stored, 20);
  }

  async function request(action, payload) {
    if (!BACKEND_URL || BACKEND_URL.indexOf('YOUR-CLOUDFLARE-SUBDOMAIN') >= 0) {
      throw new Error('Chat backend is not connected yet. Deploy the Cloudflare Worker, then set its URL in js/backend-config.js.');
    }

    var response;
    try {
      response = await fetch(BACKEND_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ action: action }, payload || {}))
      });
    } catch (err) {
      throw new Error('Could not reach the chat server. Check the Worker URL and allowed website origin.');
    }

    var result;
    try {
      result = await response.json();
    } catch (err) {
      throw new Error('The chat server returned an invalid response.');
    }

    if (!response.ok || (result && result.error)) {
      throw new Error((result && result.error) || ('Chat server returned HTTP ' + response.status + '.'));
    }
    return result;
  }

  function validGithubUrl(input) {
    var url = String(input || '').trim();
    return /^https:\/\/github\.com\/[^/]+\/[^/]+\/(?:blob|raw)\/[^/]+\/.+/i.test(url) ||
      /^https:\/\/github\.com\/[^/]+\/[^/]+\/tree\/[^/]+(?:\/.*)?$/i.test(url) ||
      /^https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/[^/]+\/.+/i.test(url);
  }

  function makeId(prefix) {
    return prefix + Date.now().toString(36) + makeRandomHex(6);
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
    if (!validGithubUrl(url)) throw new Error('Use a public GitHub file or folder link over HTTPS.');

    var featured = Array.isArray(CFG.featured) ? CFG.featured : [];
    if (featured.some(function (item) {
      return String(item.name).toLowerCase() === name.toLowerCase();
    })) {
      throw new Error('That name is already used by a featured link. Pick a different name.');
    }

    var saved = readJson(KEYS.links, []);
    if (!Array.isArray(saved)) saved = [];

    var existing = saved.find(function (item) {
      return String(item.name).toLowerCase() === name.toLowerCase();
    });

    if (existing) {
      existing.url = url;
    } else {
      saved.push({
        id: makeId('local_'),
        name: name,
        url: url,
        builtin: false
      });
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

    var next = saved.filter(function (item) {
      return item.id !== id;
    });

    if (next.length === saved.length) {
      throw new Error('That saved link no longer exists.');
    }

    writeJson(KEYS.links, next);
    return getSavedLinks();
  }

  function getUpdates() {
    var updates = Array.isArray(CFG.updates) ? CFG.updates : [];
    var signature = JSON.stringify(updates);
    return {
      usig: signature.length + '.' + updates.length,
      updates: updates
    };
  }

  function staffDisabled() {
    throw new Error('Staff controls need authenticated server-side roles. They are unavailable in device-ID chat mode.');
  }

  var api = {
    getMe: function () {
      return { email: '', role: 'user' };
    },

    getSavedLinks: getSavedLinks,
    saveLink: saveLink,
    deleteLink: deleteLink,

    getChat: function (sig) {
      return request('getChat', {
        sig: sig || '',
        deviceId: getDeviceId(),
        username: currentUsername()
      });
    },

    postChat: function (name, message) {
      name = cleanText(name, 20);
      message = cleanText(message, 300);

      if (!name) throw new Error('Pick a username first.');
      if (!message) return api.getChat('');

      return request('postChat', {
        deviceId: getDeviceId(),
        username: name,
        message: message
      });
    },

    getOlderChat: function (beforeId, have) {
      return request('getOlderChat', {
        deviceId: getDeviceId(),
        username: currentUsername(),
        beforeId: Number(beforeId) || 0,
        have: Number(have) || 0
      });
    },

    postImage: function (name, id, b64) {
      return request('postImage', {
        deviceId: getDeviceId(),
        username: cleanText(name, 20),
        id: String(id || ''),
        b64: String(b64 || '')
      });
    },

    getImages: function (ids) {
      return request('getImages', {
        deviceId: getDeviceId(),
        username: currentUsername(),
        ids: Array.isArray(ids) ? ids.slice(0, 3) : []
      });
    },

    archiveImage: function (id) {
      return request('archiveImage', { id: String(id || '') });
    },

    ping: function (game, name, knownUpdateSig) {
      var state = getUpdates();
      var result = {
        online: [],
        role: 'user',
        usig: state.usig
      };
      if (knownUpdateSig !== state.usig) result.updates = state.updates;
      return result;
    },

    getUpdates: getUpdates,

    getImagesLocalOnly: function () { return {}; },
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
