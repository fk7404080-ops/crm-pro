const NOT_FOUND = Symbol("not_found");

export class HashTable {
  constructor(initialCapacity = 16) {
    this._buckets = Array.from({ length: initialCapacity }, () => []);
    this._size = 0;
  }

  _index(key) {
    const s = String(key);
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0) % this._buckets.length;
  }

  _resize() {
    const old = this._buckets;
    this._buckets = Array.from({ length: old.length * 2 }, () => []);
    this._size = 0;
    for (const bucket of old) {
      for (const [k, v] of bucket) this.put(k, v);
    }
  }

  put(key, value) {
    if (this._size / this._buckets.length > 0.75) this._resize();
    const bucket = this._buckets[this._index(key)];
    for (const entry of bucket) {
      if (entry[0] === key) {
        entry[1] = value;
        return;
      }
    }
    bucket.push([key, value]);
    this._size += 1;
  }

  get(key, fallback = null) {
    const bucket = this._buckets[this._index(key)];
    for (const [k, v] of bucket) {
      if (k === key) return v;
    }
    return fallback;
  }

  has(key) {
    return this.get(key, NOT_FOUND) !== NOT_FOUND;
  }

  remove(key) {
    const bucket = this._buckets[this._index(key)];
    for (let i = 0; i < bucket.length; i++) {
      if (bucket[i][0] === key) {
        const [, val] = bucket.splice(i, 1)[0];
        this._size -= 1;
        return val;
      }
    }
    return null;
  }

  get size() {
    return this._size;
  }
}

function compareKeys(a, b) {
  if (Array.isArray(a) && Array.isArray(b)) {
    const len = Math.min(a.length, b.length);
    for (let i = 0; i < len; i++) {
      const c = compareKeys(a[i], b[i]);
      if (c !== 0) return c;
    }
    return a.length - b.length;
  }
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

class AVLNode {
  constructor(key, value) {
    this.key = key;
    this.value = value;
    this.left = null;
    this.right = null;
    this.height = 1;
  }
}

export class AVLTree {
  constructor() {
    this._root = null;
  }

  _h(node) {
    return node ? node.height : 0;
  }

  _update(node) {
    node.height = 1 + Math.max(this._h(node.left), this._h(node.right));
  }

  _balance(node) {
    return this._h(node.left) - this._h(node.right);
  }

  _rotateRight(y) {
    const x = y.left;
    const t2 = x.right;
    x.right = y;
    y.left = t2;
    this._update(y);
    this._update(x);
    return x;
  }

  _rotateLeft(x) {
    const y = x.right;
    const t2 = y.left;
    y.left = x;
    x.right = t2;
    this._update(x);
    this._update(y);
    return y;
  }

  _rebalance(node) {
    this._update(node);
    const b = this._balance(node);
    if (b > 1) {
      if (this._balance(node.left) < 0) node.left = this._rotateLeft(node.left);
      return this._rotateRight(node);
    }
    if (b < -1) {
      if (this._balance(node.right) > 0) node.right = this._rotateRight(node.right);
      return this._rotateLeft(node);
    }
    return node;
  }

  insert(key, value) {
    const ins = (node) => {
      if (!node) return new AVLNode(key, value);
      const cmp = compareKeys(key, node.key);
      if (cmp < 0) node.left = ins(node.left);
      else if (cmp > 0) node.right = ins(node.right);
      else {
        node.value = value;
        return node;
      }
      return this._rebalance(node);
    };
    this._root = ins(this._root);
  }

  delete(key) {
    const minNode = (n) => {
      while (n.left) n = n.left;
      return n;
    };
    const del = (node, k) => {
      if (!node) return null;
      const cmp = compareKeys(k, node.key);
      if (cmp < 0) node.left = del(node.left, k);
      else if (cmp > 0) node.right = del(node.right, k);
      else {
        if (!node.left) return node.right;
        if (!node.right) return node.left;
        const succ = minNode(node.right);
        node.key = succ.key;
        node.value = succ.value;
        node.right = del(node.right, succ.key);
      }
      return this._rebalance(node);
    };
    this._root = del(this._root, key);
  }

  values() {
    const out = [];
    const walk = (node) => {
      if (!node) return;
      walk(node.left);
      out.push(node.value);
      walk(node.right);
    };
    walk(this._root);
    return out;
  }
}

class TrieNode {
  constructor() {
    this.children = new Map();
    this.ids = new Set();
  }
}

export class Trie {
  constructor() {
    this._root = new TrieNode();
  }

  insert(word, id) {
    let node = this._root;
    for (const ch of String(word).toLowerCase()) {
      if (!node.children.has(ch)) node.children.set(ch, new TrieNode());
      node = node.children.get(ch);
      node.ids.add(id);
    }
  }

  searchPrefix(prefix) {
    let node = this._root;
    for (const ch of String(prefix).toLowerCase()) {
      if (!node.children.has(ch)) return [];
      node = node.children.get(ch);
    }
    return [...node.ids];
  }
}

export class UndoStack {
  constructor() {
    this._items = [];
  }
  push(item) {
    this._items.push(item);
  }
  pop() {
    return this._items.length ? this._items.pop() : null;
  }
}

export class FifoQueue {
  constructor({ stillValid = () => true } = {}) {
    this._items = [];
    this._head = 0;
    this._stillValid = stillValid;
  }

  enqueue(item) {
    this._items.push(item);
  }

  dequeue() {
    while (this._head < this._items.length) {
      const item = this._items[this._head++];
      if (this._head > 64 && this._head * 2 > this._items.length) {
        this._items = this._items.slice(this._head);
        this._head = 0;
      }
      if (this._stillValid(item)) return item;
    }
    return null;
  }
}

export class PriorityQueue {
  constructor({ priority, stillValid = () => true }) {
    this._heap = [];
    this._seq = 0;
    this._priority = priority;
    this._stillValid = stillValid;
  }

  _higher(a, b) {
    if (a.prio !== b.prio) return a.prio > b.prio;
    return a.seq < b.seq;
  }

  push(item) {
    this._heap.push({ prio: this._priority(item), seq: this._seq++, item });
    let i = this._heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this._higher(this._heap[i], this._heap[p])) {
        [this._heap[i], this._heap[p]] = [this._heap[p], this._heap[i]];
        i = p;
      } else break;
    }
  }

  _popRaw() {
    if (!this._heap.length) return null;
    const top = this._heap[0];
    const last = this._heap.pop();
    if (this._heap.length) {
      this._heap[0] = last;
      let i = 0;
      while (true) {
        const l = i * 2 + 1;
        const r = l + 1;
        let best = i;
        if (l < this._heap.length && this._higher(this._heap[l], this._heap[best])) best = l;
        if (r < this._heap.length && this._higher(this._heap[r], this._heap[best])) best = r;
        if (best === i) break;
        [this._heap[i], this._heap[best]] = [this._heap[best], this._heap[i]];
        i = best;
      }
    }
    return top.item;
  }

  pop() {
    while (this._heap.length) {
      const item = this._popRaw();
      if (this._stillValid(item)) return item;
    }
    return null;
  }
}

class ListNode {
  constructor(value, next = null) {
    this.value = value;
    this.next = next;
  }
}

export class LinkedList {
  constructor() {
    this._head = null;
    this._size = 0;
  }

  prepend(value) {
    this._head = new ListNode(value, this._head);
    this._size += 1;
  }

  first(limit) {
    const out = [];
    let cur = this._head;
    while (cur && out.length < limit) {
      out.push(cur.value);
      cur = cur.next;
    }
    return out;
  }

  get length() {
    return this._size;
  }
}

export class LRUCache {
  constructor(capacity = 64) {
    this.capacity = capacity;
    this._map = new Map();
  }

  get(key) {
    if (!this._map.has(key)) return null;
    const val = this._map.get(key);
    this._map.delete(key);
    this._map.set(key, val);
    return val;
  }

  put(key, value) {
    if (this._map.has(key)) this._map.delete(key);
    this._map.set(key, value);
    if (this._map.size > this.capacity) {
      const oldest = this._map.keys().next().value;
      this._map.delete(oldest);
    }
  }

  clear() {
    this._map.clear();
  }
}

export function mergeSort(items, { key = (x) => x, reverse = false } = {}) {
  if (items.length <= 1) return [...items];
  const mid = Math.floor(items.length / 2);
  const left = mergeSort(items.slice(0, mid), { key, reverse });
  const right = mergeSort(items.slice(mid), { key, reverse });
  const result = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    const ka = key(left[i]);
    const kb = key(right[j]);
    const takeLeft = reverse ? ka >= kb : ka <= kb;
    if (takeLeft) result.push(left[i++]);
    else result.push(right[j++]);
  }
  while (i < left.length) result.push(left[i++]);
  while (j < right.length) result.push(right[j++]);
  return result;
}
