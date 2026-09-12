/**
 * Prevents sync loops (echoes) when URLs pulled from other devices
 * are inserted locally via chrome.history.addUrl().
 */
class EchoPreventer {
  private cache = new Map<string, number>();
  private readonly TTL_MS = 20000; // 20 seconds TTL

  public markAsEcho(url: string): void {
    this.cleanup();
    this.cache.set(url, Date.now() + this.TTL_MS);
  }

  public isEcho(url: string): boolean {
    this.cleanup();
    const expiry = this.cache.get(url);
    if (!expiry) return false;
    if (Date.now() > expiry) {
      this.cache.delete(url);
      return false;
    }
    return true;
  }

  private cleanup(): void {
    const now = Date.now();
    for (const [url, expiry] of this.cache.entries()) {
      if (now > expiry) {
        this.cache.delete(url);
      }
    }
  }
}

export const echoPreventer = new EchoPreventer();
