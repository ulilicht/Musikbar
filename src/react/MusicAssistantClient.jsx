import { checkSchemaCompatibility } from './api/maContract.mjs';

class SimpleEventEmitter {
  constructor() {
    this.listeners = new Map();
  }

  on(event, handler) {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, new Set());
    }
    this.listeners.get(event).add(handler);
    return this;
  }

  off(event, handler) {
    if (!this.listeners.has(event)) {
      return this;
    }
    this.listeners.get(event).delete(handler);
    if (this.listeners.get(event).size === 0) {
      this.listeners.delete(event);
    }
    return this;
  }

  removeAllListeners(event) {
    if (event) {
      this.listeners.delete(event);
    } else {
      this.listeners.clear();
    }
    return this;
  }

  emit(event, ...args) {
    if (!this.listeners.has(event)) {
      return false;
    }
    for (const handler of this.listeners.get(event)) {
      handler(...args);
    }
    return true;
  }
}

const RECONNECT_DELAYS_MS = [250, 4000, 15000];

class MusicAssistantClient extends SimpleEventEmitter {
  constructor(url, token) {
    super();
    this.url = url;
    this.token = token;
    this.ws = null;
    this.players = {};
    this.queues = {};
    this.serverInfo = null;
    this.schemaCompatibility = null;
    this.isConnected = false;
    this.isAuthenticated = false;
    this.shouldReconnect = true;
    this.reconnectTimer = null;
    this.connectStartedAt = 0;
    this.verifyPromise = null;
    this.consecutiveReconnectFailures = 0;
    this.lifecycleListenersAttached = false;
    this.authFailed = false;
    this.connectionId = null;
    this.messageId = 1;
    this.pendingRequests = new Map();
  }

  setupLifecycleListeners() {
    if (this.lifecycleListenersAttached) return;
    this.lifecycleListenersAttached = true;

    this.onOnline = () => {
      console.log("[MusicAssistantClient] Network online event detected. Verifying connection...");
      this.consecutiveReconnectFailures = 0;
      this.verifyConnectionAndRefresh();
    };

    this.onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        this.verifyConnectionAndRefresh();
      }
    };

    window.addEventListener("online", this.onOnline);
    document.addEventListener("visibilitychange", this.onVisibilityChange);
  }

  verifyConnectionAndRefresh({ timeoutMs = 2000 } = {}) {
    if (this.authFailed) {
      return Promise.resolve({ ok: false, reason: "auth_failed" });
    }
    if (this.verifyPromise) {
      return this.verifyPromise;
    }

    this.verifyPromise = (async () => {
      const elapsedSinceConnect = Date.now() - this.connectStartedAt;

      if (this.ws && this.ws.readyState === WebSocket.CONNECTING && elapsedSinceConnect < 3000) {
        return { ok: false, reason: "connecting" };
      }

      if (this.ws && this.ws.readyState === WebSocket.OPEN && !this.isAuthenticated && elapsedSinceConnect < 3000) {
        return { ok: false, reason: "authenticating" };
      }

      if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.isConnected || !this.isAuthenticated) {
        console.log("[MusicAssistantClient] Connection inactive on open, reconnecting...");
        if (this.reconnectTimer) {
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        this.emit("systemReady", false);
        this.connect();
        return { ok: false, reason: "reconnecting" };
      }

      try {
        await this.refreshState(timeoutMs);
        return { ok: true };
      } catch (err) {
        if (this.authFailed) {
          return { ok: false, reason: "auth_failed" };
        }
        console.warn("[MusicAssistantClient] Liveness check failed, reconnecting...", err?.message || err);
        this.emit("systemReady", false);
        this.connect();
        return { ok: false, reason: "reconnecting" };
      }
    })().finally(() => {
      this.verifyPromise = null;
    });

    return this.verifyPromise;
  }

  disconnect() {
    this.shouldReconnect = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.lifecycleListenersAttached) {
      window.removeEventListener("online", this.onOnline);
      document.removeEventListener("visibilitychange", this.onVisibilityChange);
      this.lifecycleListenersAttached = false;
    }
    if (this.ws) {
      try {
        this.ws.onopen = null;
        this.ws.onclose = null;
        this.ws.onerror = null;
        this.ws.onmessage = null;
        this.ws.close();
      } catch (e) {
        // ignore
      }
      this.ws = null;
    }
    this.isConnected = false;
    this.isAuthenticated = false;
    this.verifyPromise = null;
    for (const [id, req] of this.pendingRequests.entries()) {
      if (req.timeoutId) clearTimeout(req.timeoutId);
      req.reject(new Error("WebSocket disconnected"));
    }
    this.pendingRequests.clear();
  }

  connect() {
    // Cancel any existing reconnect timer and close existing socket
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.onopen = null;
        this.ws.onclose = null;
        this.ws.onerror = null;
        this.ws.onmessage = null;
        this.ws.close();
      } catch (e) {
        // ignore
      }
      this.ws = null;
    }

    this.isConnected = false;
    this.isAuthenticated = false;
    this.connectStartedAt = Date.now();
    for (const [id, req] of this.pendingRequests.entries()) {
      if (req.timeoutId) clearTimeout(req.timeoutId);
      req.reject(new Error("WebSocket reconnecting"));
    }
    this.pendingRequests.clear();

    this.shouldReconnect = true;
    this.authFailed = false;
    this.setupLifecycleListeners();

    // Construct WebSocket URL from HTTP URL (sanitizing trailing slashes)
    const cleanUrl = (this.url || "").replace(/\/+$/, "");
    const wsUrl = cleanUrl.replace(/^http/, "ws") + "/ws";

    let ws;
    try {
      ws = new WebSocket(wsUrl);
      this.ws = ws;
    } catch (e) {
      console.error("[MusicAssistantClient] Failed to construct WebSocket", e);
      this.ws = null;
      this.isConnected = false;
      this.isAuthenticated = false;
      this.emit("systemReady", false);
      if (this.shouldReconnect && !this.authFailed) {
        this.emitConnectionError("connection", "Unable to reach the server. Check URL/port.", e?.message || "WebSocket error");
      }
      return;
    }

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.isConnected = true;
      this.authenticate();
    };

    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      try {
        const data = JSON.parse(event.data);
        this.handleMessage(data);
      } catch (e) {
        console.error("Error parsing MA message", e);
      }
    };

    ws.onclose = (event) => {
      if (this.ws !== ws) return;
      this.isConnected = false;
      this.isAuthenticated = false;
      this.emit("systemReady", false);

      // Immediately reject pending requests so they do not linger and trigger timeout error screens
      for (const [id, req] of this.pendingRequests.entries()) {
        if (req.timeoutId) clearTimeout(req.timeoutId);
        req.reject(new Error(`WebSocket closed (${event?.reason || "connection lost"})`));
      }
      this.pendingRequests.clear();

      if (this.shouldReconnect && !this.authFailed) {
        this.scheduleReconnect(event?.reason || "WebSocket closed");
      }
    };

    ws.onerror = (err) => {
      if (this.ws !== ws) return;
      console.error("MA WebSocket error", err);
      for (const [id, req] of this.pendingRequests.entries()) {
        if (req.timeoutId) clearTimeout(req.timeoutId);
        req.reject(new Error("WebSocket error"));
      }
      this.pendingRequests.clear();
    };
  }

  scheduleReconnect(reason) {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    const attemptIndex = this.consecutiveReconnectFailures;
    this.consecutiveReconnectFailures += 1;

    if (attemptIndex < RECONNECT_DELAYS_MS.length) {
      const delayMs = RECONNECT_DELAYS_MS[attemptIndex];
      if (attemptIndex > 0) {
        this.emitConnectionError("connection", "Unable to reach the server. Reconnecting...", reason);
      }
      this.reconnectTimer = setTimeout(() => this.connect(), delayMs);
    } else {
      console.log("[MusicAssistantClient] Max background reconnect attempts reached. Pausing until popover opens or network changes.");
      this.emitConnectionError(
        "connection",
        "Unable to reach the server. Will retry when you reopen Musikbar.",
        reason
      );
    }
  }

  authenticate() {
    // Try 'auth' command with token
    this.sendCommand('auth', { token: this.token, client_id: 'musikbar' })
      .then(() => {
        this.isAuthenticated = true;
        this.consecutiveReconnectFailures = 0;
        this.emit('systemReady', true);
        this.startListening();
      })
      .catch(err => {
        console.error('Authentication failed', err);
        this.isAuthenticated = false;
        this.authFailed = true;
        this.shouldReconnect = false;
        this.emitConnectionError("auth", "Authentication failed. Please update your token.", err?.message || "Authentication failed");
        if (this.ws) {
          try {
            this.ws.close();
          } catch (e) {
            // ignore
          }
        }
      });
  }

  fetchPlayers(timeoutMs = 30000) {
    return this.sendCommand('players/all', { return_unavailable: false, return_disabled: false }, timeoutMs)
      .then(players => {
        if (Array.isArray(players)) {
          const nextPlayers = {};
          players.forEach(p => {
            nextPlayers[p.player_id] = p;
          });
          this.players = nextPlayers;
        }
        return players;
      });
  }

  async refreshState(timeoutMs = 30000) {
    const [players, queues] = await Promise.all([
      this.fetchPlayers(timeoutMs),
      this.fetchQueues(timeoutMs)
    ]);

    this.emitState("refresh");
    return { players, queues };
  }

  startListening() {
    // Fetch initial players and queues
    this.refreshState().catch(err => {
      console.error('Failed to fetch initial state', err);
      if (this.isAuthErrorMessage(err?.message)) {
        this.isAuthenticated = false;
        this.authFailed = true;
        this.shouldReconnect = false;
        this.emitConnectionError("auth", "Authentication failed. Please update your token.", err?.message || "Authentication failed");
        if (this.ws) {
          try {
            this.ws.close();
          } catch (e) {
            // ignore
          }
        }
      }
    });
  }

  fetchQueues(timeoutMs = 30000) {
    return this.sendCommand('player_queues/all', {}, timeoutMs)
      .then(queues => {
        if (Array.isArray(queues)) {
          const nextQueues = {};
          queues.forEach(q => {
            nextQueues[q.queue_id] = q;
          });
          this.queues = nextQueues;
        }
        return queues;
      });
  }

  handleMessage(data) {
    if (data.server_id && data.server_version) {
      this.serverInfo = data;
      this.schemaCompatibility = checkSchemaCompatibility(data);
      console.log(`[MusicAssistantClient] Connected to MA server ${data.server_version} (schema ${data.schema_version})`);
      if (this.schemaCompatibility.status === 'newer' || this.schemaCompatibility.status === 'older') {
        console.warn(`[MusicAssistantClient] ${this.schemaCompatibility.message}`);
      }
      return;
    }

    if (data.event) {
      this.handleEvent(data);
      return;
    }

    // Handle Command Responses
    // MA returns message_id as string sometimes, we store as number.
    const msgId = Number(data.message_id);
    if (!isNaN(msgId) && this.pendingRequests.has(msgId)) {
      const { resolve, reject, timeoutId } = this.pendingRequests.get(msgId);
      if (timeoutId) clearTimeout(timeoutId);
      this.pendingRequests.delete(msgId);

      // MA error format
      if (data.error) {
        const message = String(data.error);
        if (this.isAuthErrorMessage(message)) {
          this.authFailed = true;
          this.shouldReconnect = false;
          this.emitConnectionError("auth", "Authentication failed. Please update your token.", message);
          if (this.ws) {
            try {
              this.ws.close();
            } catch (e) {
              // ignore
            }
          }
        }
        reject(new Error(message));
      } else {
        // Success
        const result = data.result !== undefined ? data.result : data;
        const resultErrorMessage = this.extractErrorMessage(result);
        if (resultErrorMessage && this.isAuthErrorMessage(resultErrorMessage)) {
          this.authFailed = true;
          this.shouldReconnect = false;
          this.emitConnectionError("auth", "Authentication failed. Please update your token.", resultErrorMessage);
          if (this.ws) {
            try {
              this.ws.close();
            } catch (e) {
              // ignore
            }
          }
          reject(new Error(resultErrorMessage));
          return;
        }
        if (result === false) {
          reject(new Error("Authentication failed"));
        } else {
          resolve(result);
        }
      }
    }
  }

  handleEvent(data) {
    const { event, data: eventData } = data;

    const playerId = eventData?.player_id || data.object_id;
    if (event === 'player_added' && playerId) {
      this.players[playerId] = {
        ...(this.players[playerId] || {}),
        ...(eventData || {})
      };
      // Fetch queues again to ensure we have the queue for this new player
      this.fetchQueues().then(() => this.emitState()).catch(() => {});
    } else if (event === 'player_updated' && playerId) {
      this.players[playerId] = {
        ...(this.players[playerId] || {}),
        ...(eventData || {})
      };
      this.emitState();
    } else if (event === 'player_removed' && playerId) {
      delete this.players[playerId];
      this.emitState();
    } else if (event === 'queue_updated' || event === 'queue_items_updated' || event === 'queue_added') {
      const queueId = eventData?.queue_id || data.object_id;
      if (queueId) {
        this.queues[queueId] = {
          ...(this.queues[queueId] || {}),
          ...(eventData || {})
        };
        this.emitState();
      }
    }
  }

  emitState(source = "event") {
    // Combine into the format the UI expects (or a simplified one)
    // For now, we emit the raw-ish objects but structured for easy UI consumption
    const state = {
      players: Object.values(this.players),
      queues: Object.values(this.queues),
      isRefresh: source === "refresh"
    };
    this.emit("stateChanged", state);
  }

  emitConnectionError(type, message, detail) {
    this.emit("connectionError", {
      type: type || "unknown",
      message: message || "Connection error",
      detail: detail || ""
    });
  }

  isAuthErrorMessage(message) {
    if (!message) return false;
    const normalized = message.toLowerCase();
    return normalized.includes("auth") || normalized.includes("unauthorized") || normalized.includes("forbidden");
  }

  extractErrorMessage(result) {
    if (!result) return "";
    if (typeof result === "string") return result;
    if (typeof result === "object") {
      if (typeof result.error === "string") return result.error;
      if (typeof result.message === "string") return result.message;
      if (typeof result.details === "string") return result.details;
      if (typeof result.detail === "string") return result.detail;
      if (typeof result.error_code === "number" && typeof result.details === "string") {
        return `${result.error_code}: ${result.details}`;
      }
    }
    return "";
  }

  async sendCommand(command, args = {}, timeoutMs = 30000) {
    if (!this.isConnected || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('WebSocket not connected');
    }

    const id = this.messageId++;
    const payload = {
      message_id: id,
      command: command,
      args: args
    };

    return new Promise((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        if (this.pendingRequests.has(id)) {
          this.pendingRequests.delete(id);
          reject(new Error(`Command ${command} timed out`));
        }
      }, timeoutMs);

      this.pendingRequests.set(id, { resolve, reject, command, timeoutId });

      try {
        this.ws.send(JSON.stringify(payload));
      } catch (e) {
        clearTimeout(timeoutId);
        this.pendingRequests.delete(id);
        reject(e);
      }
    });
  }

  // --- Public API for App.js ---

  async getPlayers() {
    return Object.values(this.players);
  }

  play(playerId) {
    return this.sendCommand("players/cmd/play", { player_id: playerId });
  }

  pause(playerId) {
    return this.sendCommand("players/cmd/pause", { player_id: playerId });
  }

  playPause(playerId) {
    return this.sendCommand("players/cmd/play_pause", { player_id: playerId });
  }

  next(playerId) {
    return this.sendCommand("players/cmd/next", { player_id: playerId });
  }

  previous(playerId) {
    return this.sendCommand("players/cmd/previous", { player_id: playerId });
  }

  setVolume(playerId, volume) {
    return this.sendCommand("players/cmd/volume_set", {
      player_id: playerId,
      volume_level: volume,
    });
  }

  setMute(playerId, muted) {
    return this.sendCommand("players/cmd/volume_mute", {
      player_id: playerId,
      muted: muted,
    });
  }

  playMedia(queueId, media) {
    return this.sendCommand("player_queues/play_media", {
      queue_id: queueId,
      media: media,
    });
  }

  joinPlayer(targetPlayerId, playerToJoinId) {
    const idsToAdd = Array.isArray(playerToJoinId) ? playerToJoinId : [playerToJoinId];
    return this.sendCommand("players/cmd/set_members", {
      target_player: targetPlayerId,
      player_ids_to_add: idsToAdd,
    });
  }

  transferQueue(sourceQueueId, targetQueueId, autoPlay = true) {
    return this.sendCommand("player_queues/transfer", {
      source_queue_id: sourceQueueId,
      target_queue_id: targetQueueId,
      auto_play: autoPlay,
    });
  }

  ungroupPlayer(leaderPlayerId, childPlayerIds = []) {
    if (Array.isArray(childPlayerIds) && childPlayerIds.length > 0) {
      return this.sendCommand("players/cmd/set_members", {
        target_player: leaderPlayerId,
        player_ids_to_remove: childPlayerIds,
      });
    }
    return this.sendCommand("players/cmd/ungroup", {
      player_id: leaderPlayerId,
    });
  }

  /**
   * Fetch all recommendations from the unified endpoint.
   * Returns an array of folder objects, each containing items.
   */
  async getRecommendations() {
    try {
      return await this.sendCommand("music/recommendations");
    } catch (e) {
      console.error("Failed to get recommendations", e);
      return [];
    }
  }

  /**
   * Get items from a specific recommendation category.
   * @param {string} categoryId - The item_id of the folder (e.g., 'recently_played', 'favorite_radio')
   * @param {number} limit - Maximum number of items to return
   * @returns {Promise<Array>} Array of media items
   */
  async getRecommendationsByCategory(categoryId, limit = 20) {
    try {
      const recommendations = await this.getRecommendations();
      const folder = recommendations.find(f => f.item_id === categoryId);
      if (folder && Array.isArray(folder.items) && folder.items.length > 0) {
        return folder.items.slice(0, limit);
      }
      // In MA 2.9+ / 2.10+, music/recommendations returns folder shells with empty items: []
      // Fallback directly to specific library endpoints
      return await this.fetchCategoryFallback(categoryId, limit);
    } catch (e) {
      console.warn(`Failed to get recommendations for category '${categoryId}', trying fallback:`, e);
      return await this.fetchCategoryFallback(categoryId, limit);
    }
  }

  async fetchCategoryFallback(categoryId, limit = 20) {
    try {
      if (categoryId === 'recently_played') {
        const res = await this.sendCommand("music/recently_played_items", { limit });
        return Array.isArray(res) ? res.slice(0, limit) : (res?.items || []).slice(0, limit);
      }
      if (categoryId === 'favorite_radio') {
        const res = await this.sendCommand("music/radios/library_items", { favorite: true });
        return Array.isArray(res) ? res.slice(0, limit) : (res?.items || []).slice(0, limit);
      }
      if (categoryId === 'favorite_playlists') {
        const res = await this.sendCommand("music/playlists/library_items", { favorite: true });
        return Array.isArray(res) ? res.slice(0, limit) : (res?.items || []).slice(0, limit);
      }
      if (categoryId === 'random_artists') {
        const res = await this.sendCommand("music/artists/library_items", { favorite: true });
        let items = Array.isArray(res) ? res : (res?.items || []);
        items = [...items].sort(() => 0.5 - Math.random());
        return items.slice(0, limit);
      }
    } catch (err) {
      console.error(`Fallback failed for category '${categoryId}'`, err);
    }
    return [];
  }
}

export default MusicAssistantClient;
