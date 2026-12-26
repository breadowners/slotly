export class BridgeError extends Error {
 constructor(message: string, readonly status: number, readonly log?: string) { super(message); this.name = 'BridgeError'; }
 /** No bridge at all (static hosting, or the dev server is not running). */
 get unavailable() { return this.status === 0 || this.status === 404 || this.status === 405; }
}
