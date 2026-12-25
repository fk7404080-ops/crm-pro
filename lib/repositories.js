import { AVLTree, HashTable, Trie } from "./dataStructures.js";
import { ConflictError, NotFoundError } from "./errors.js";
import { Role, User } from "./models.js";

export class Repository {
  static entityName = "Item";

  constructor(entityName = "Item") {
    this.entityName = entityName;
    this._items = new Map();
    this._nextId = 1;
  }

  nextId() {
    const val = this._nextId;
    this._nextId += 1;
    return val;
  }

  peekNextId() {
    return this._nextId;
  }

  restoreNextId(val) {
    this._nextId = Math.max(this._nextId, val);
  }

  get(itemId, { includeDeleted = false } = {}) {
    const item = this._items.get(Number(itemId)) || null;
    if (!item) return null;
    if (item.isDeleted && !includeDeleted) return null;
    return item;
  }

  require(itemId, { includeDeleted = false } = {}) {
    const item = this.get(itemId, { includeDeleted });
    if (!item) throw new NotFoundError(`${this.entityName} not found.`);
    return item;
  }

  add(item) {
    this._items.set(item.id, item);
    this._onAdd(item);
    this.restoreNextId(item.id + 1);
    return item;
  }

  remove(itemId) {
    const item = this.require(itemId, { includeDeleted: true });
    this._items.delete(item.id);
    this._onRemove(item);
    return item;
  }

  softDelete(itemId) {
    const item = this.require(itemId);
    item.softDelete();
    this._onSoftDelete(item);
    return item;
  }

  restoreItem(itemId) {
    const item = this.require(itemId, { includeDeleted: true });
    if (!item.isDeleted) return item;
    item.restore();
    this._onRestore(item);
    return item;
  }

  all({ includeDeleted = false } = {}) {
    const list = [...this._items.values()];
    return includeDeleted ? list : list.filter((i) => !i.isDeleted);
  }

  deleted() {
    return [...this._items.values()].filter((i) => i.isDeleted);
  }

  get length() {
    return this.all().length;
  }

  _onAdd(_item) {}
  _onRemove(_item) {}
  _onSoftDelete(_item) {}
  _onRestore(_item) {}
}

export class UserRepository extends Repository {
  constructor() {
    super("User");
    this._byEmail = new HashTable();
    this._byName = new AVLTree();
    this._names = new Trie();
  }

  create(name, email, passwordHash, businessId = 0, role = Role.EMPLOYEE, permissions = null, meta = {}) {
    const cleanEmail = String(email).trim().toLowerCase();
    if (this.byEmail(cleanEmail, { includeDeleted: true }) !== null) {
      throw new ConflictError("This email is already registered.");
    }
    return this.add(
      new User(this.nextId(), name.trim(), cleanEmail, passwordHash, businessId, role, permissions, true, meta),
    );
  }

  byEmail(email, { includeDeleted = false } = {}) {
    const user = this._byEmail.get(String(email).trim().toLowerCase());
    if (!user) return null;
    if (user.isDeleted && !includeDeleted) return null;
    return user;
  }

  sortedByName({ includeDeleted = false } = {}) {
    const list = this._byName.values();
    return includeDeleted ? list : list.filter((u) => !u.isDeleted);
  }

  searchPrefix(prefix) {
    const ids = new Set(this._names.searchPrefix(prefix));
    return [...ids]
      .sort((a, b) => a - b)
      .map((id) => this._items.get(id))
      .filter((u) => u && !u.isDeleted);
  }

  _rebuildTrie() {
    this._names = new Trie();
    for (const u of this._items.values()) {
      if (!u.isDeleted) this._names.insert(u.name, u.id);
    }
  }

  _onAdd(user) {
    this._byEmail.put(user.email, user);
    if (!user.isDeleted) {
      this._byName.insert([user.name.toLowerCase(), user.id], user);
      this._names.insert(user.name, user.id);
    }
  }

  _onRemove(user) {
    this._byEmail.remove(user.email);
    this._byName.delete([user.name.toLowerCase(), user.id]);
    this._rebuildTrie();
  }

  _onSoftDelete(user) {
    this._byName.delete([user.name.toLowerCase(), user.id]);
    this._rebuildTrie();
  }

  _onRestore(user) {
    this._byName.insert([user.name.toLowerCase(), user.id], user);
    this._names.insert(user.name, user.id);
  }
}
