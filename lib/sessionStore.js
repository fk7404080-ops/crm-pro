import session from "express-session";

const DAY = 86_400;
export class RedisSessionStore extends session.Store {
  constructor(client, prefix = "crm:sess:") {
    super();
    this.client = client;
    this.prefix = prefix;
  }
  _ttl(sess) {
    const ms = sess?.cookie?.maxAge;
    return ms ? Math.max(1, Math.ceil(ms / 1000)) : DAY;
  }
  get(sid, cb) {
    this.client.get(this.prefix + sid).then((v) => cb(null, v ? JSON.parse(v) : null)).catch(cb);
  }
  set(sid, sess, cb = () => {}) {
    this.client.set(this.prefix + sid, JSON.stringify(sess), "EX", this._ttl(sess)).then(() => cb(null)).catch(cb);
  }
  destroy(sid, cb = () => {}) {
    this.client.del(this.prefix + sid).then(() => cb(null)).catch(cb);
  }
  touch(sid, sess, cb = () => {}) {
    this.client.expire(this.prefix + sid, this._ttl(sess)).then(() => cb(null)).catch(cb);
  }
}
