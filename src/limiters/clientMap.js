import { requirePositiveInteger } from './options.js';

export const DEFAULT_MAX_CLIENTS = 100_000;

/**
 * A Map of client -> state that holds at most maxClients entries, so a flood from many IPs can't exhaust memory.
 *
 * Every set() marks that client as the most recently seen. When the map is full, a new client replaces the ones
 * not seen for longest. Limiters call set() for blocked requests too, so a client that keeps sending stays limited.
 */
export class ClientMap extends Map {
  constructor(maxClients = DEFAULT_MAX_CLIENTS) {
    super();
    this.maxClients = requirePositiveInteger('maxClients', maxClients);
  }

  set(client, state) {
    // Maps iterate in insertion order, so re-inserting keeps the least recently seen clients first
    this.delete(client);
    if (this.size >= this.maxClients) this.#evictOldest();
    return super.set(client, state);
  }

  #evictOldest() {
    // Evict 1% at a time: finding the first key of a large Map after many deletions is slow
    let remaining = Math.ceil(this.maxClients / 100);
    for (const client of this.keys()) {
      this.delete(client);
      if (--remaining === 0) break;
    }
  }
}
