from __future__ import annotations

import heapq
from collections import OrderedDict, deque
from typing import Any, Callable, Generic, Iterator, Optional, TypeVar

K = TypeVar("K")
V = TypeVar("V")
T = TypeVar("T")

_NOT_FOUND = object()

class HashTable(Generic[K, V]):

    def __init__(self, capacity: int = 16) -> None:
        self._buckets: list[list[list[Any]]] = [[] for _ in range(capacity)]
        self._size = 0

    def _index(self, key: K) -> int:
        return hash(key) % len(self._buckets)

    def _resize(self) -> None:
        old = self._buckets
        self._buckets = [[] for _ in range(len(old) * 2)]
        self._size = 0
        for bucket in old:
            for k, v in bucket:
                self.put(k, v)

    def put(self, key: K, value: V) -> None:
        if self._size / len(self._buckets) > 0.75:
            self._resize()
        bucket = self._buckets[self._index(key)]
        for entry in bucket:
            if entry[0] == key:
                entry[1] = value
                return
        bucket.append([key, value])
        self._size += 1

    def get(self, key: K, default: Any = None) -> Any:
        for k, v in self._buckets[self._index(key)]:
            if k == key:
                return v
        return default

    def remove(self, key: K) -> Optional[V]:
        bucket = self._buckets[self._index(key)]
        for i, (k, v) in enumerate(bucket):
            if k == key:
                del bucket[i]
                self._size -= 1
                return v
        return None

    def __contains__(self, key: object) -> bool:
        return self.get(key, _NOT_FOUND) is not _NOT_FOUND  # type: ignore[arg-type]

    def __len__(self) -> int:
        return self._size

class _AVLNode(Generic[K, V]):
    def __init__(self, key: K, value: V) -> None:
        self.key = key
        self.value = value
        self.left: Optional[_AVLNode[K, V]] = None
        self.right: Optional[_AVLNode[K, V]] = None
        self.height = 1

class AVLTree(Generic[K, V]):

    def __init__(self) -> None:
        self._root: Optional[_AVLNode[K, V]] = None

    @staticmethod
    def _h(node: Optional[_AVLNode[K, V]]) -> int:
        return node.height if node else 0

    def _update(self, node: _AVLNode[K, V]) -> None:
        node.height = 1 + max(self._h(node.left), self._h(node.right))

    def _balance(self, node: _AVLNode[K, V]) -> int:
        return self._h(node.left) - self._h(node.right)

    def _rotate_right(self, y: _AVLNode[K, V]) -> _AVLNode[K, V]:
        x = y.left
        assert x is not None
        t2 = x.right
        x.right = y
        y.left = t2
        self._update(y)
        self._update(x)
        return x

    def _rotate_left(self, x: _AVLNode[K, V]) -> _AVLNode[K, V]:
        y = x.right
        assert y is not None
        t2 = y.left
        y.left = x
        x.right = t2
        self._update(x)
        self._update(y)
        return y

    def _rebalance(self, node: _AVLNode[K, V]) -> _AVLNode[K, V]:
        self._update(node)
        bal = self._balance(node)
        if bal > 1:
            assert node.left is not None
            if self._balance(node.left) < 0:
                node.left = self._rotate_left(node.left)
            return self._rotate_right(node)
        if bal < -1:
            assert node.right is not None
            if self._balance(node.right) > 0:
                node.right = self._rotate_right(node.right)
            return self._rotate_left(node)
        return node

    def insert(self, key: K, value: V) -> None:
        def _ins(node: Optional[_AVLNode[K, V]]) -> _AVLNode[K, V]:
            if node is None:
                return _AVLNode(key, value)
            if key < node.key:  # type: ignore[operator]
                node.left = _ins(node.left)
            elif key > node.key:  # type: ignore[operator]
                node.right = _ins(node.right)
            else:
                node.value = value
                return node
            return self._rebalance(node)

        self._root = _ins(self._root)

    def delete(self, key: K) -> None:
        def _min(n: _AVLNode[K, V]) -> _AVLNode[K, V]:
            while n.left is not None:
                n = n.left
            return n

        def _del(node: Optional[_AVLNode[K, V]], k: K) -> Optional[_AVLNode[K, V]]:
            if node is None:
                return None
            if k < node.key:  # type: ignore[operator]
                node.left = _del(node.left, k)
            elif k > node.key:  # type: ignore[operator]
                node.right = _del(node.right, k)
            else:
                if node.left is None:
                    return node.right
                if node.right is None:
                    return node.left
                succ = _min(node.right)
                node.key, node.value = succ.key, succ.value
                node.right = _del(node.right, succ.key)
            return self._rebalance(node)

        self._root = _del(self._root, key)

    def values(self) -> list[V]:
        out: list[V] = []

        def _walk(node: Optional[_AVLNode[K, V]]) -> None:
            if node is None:
                return
            _walk(node.left)
            out.append(node.value)
            _walk(node.right)

        _walk(self._root)
        return out

class _TrieNode:
    def __init__(self) -> None:
        self.children: dict[str, _TrieNode] = {}
        self.ids: set[int] = set()

class Trie:

    def __init__(self) -> None:
        self._root = _TrieNode()

    def insert(self, word: str, item_id: int) -> None:
        node = self._root
        for ch in word.lower():
            node = node.children.setdefault(ch, _TrieNode())
            node.ids.add(item_id)

    def search_prefix(self, prefix: str) -> list[int]:
        node = self._root
        for ch in prefix.lower():
            if ch not in node.children:
                return []
            node = node.children[ch]
        return list(node.ids)

class UndoStack(Generic[T]):
    def __init__(self) -> None:
        self._items: list[T] = []

    def push(self, item: T) -> None:
        self._items.append(item)

    def pop(self) -> Optional[T]:
        return self._items.pop() if self._items else None

class FifoQueue(Generic[T]):
    def __init__(self, still_valid: Callable[[T], bool] = lambda _x: True) -> None:
        self._items: deque[T] = deque()
        self._still_valid = still_valid

    def enqueue(self, item: T) -> None:
        self._items.append(item)

    def dequeue(self) -> Optional[T]:
        while self._items:
            item = self._items.popleft()
            if self._still_valid(item):
                return item
        return None

class PriorityQueue(Generic[T]):
    def __init__(self, priority: Callable[[T], int], still_valid: Callable[[T], bool] = lambda _x: True) -> None:
        self._heap: list[tuple[int, int, T]] = []
        self._seq = 0
        self._priority = priority
        self._still_valid = still_valid

    def push(self, item: T) -> None:
        self._seq += 1
        heapq.heappush(self._heap, (-self._priority(item), self._seq, item))

    def pop(self) -> Optional[T]:
        while self._heap:
            _, _, item = heapq.heappop(self._heap)
            if self._still_valid(item):
                return item
        return None

class _ListNode(Generic[T]):
    def __init__(self, value: T, next_node: Optional[_ListNode[T]] = None) -> None:
        self.value = value
        self.next = next_node

class LinkedList(Generic[T]):
    def __init__(self) -> None:
        self._head: Optional[_ListNode[T]] = None
        self._size = 0

    def prepend(self, value: T) -> None:
        self._head = _ListNode(value, self._head)
        self._size += 1

    def first(self, limit: int) -> list[T]:
        out: list[T] = []
        cur = self._head
        while cur is not None and len(out) < limit:
            out.append(cur.value)
            cur = cur.next
        return out

    def to_list(self) -> list[T]:
        return list(self)

    def __len__(self) -> int:
        return self._size

    def __iter__(self) -> Iterator[T]:
        cur = self._head
        while cur is not None:
            yield cur.value
            cur = cur.next

class LRUCache:
    def __init__(self, capacity: int = 64) -> None:
        self.capacity = capacity
        self._data: OrderedDict[str, Any] = OrderedDict()

    def get(self, key: str) -> Any:
        if key not in self._data:
            return None
        self._data.move_to_end(key)
        return self._data[key]

    def put(self, key: str, value: Any) -> None:
        self._data[key] = value
        self._data.move_to_end(key)
        if len(self._data) > self.capacity:
            self._data.popitem(last=False)

    def clear(self) -> None:
        self._data.clear()

def merge_sort(items: list[T], key: Callable[[T], Any] = lambda x: x, reverse: bool = False) -> list[T]:
    if len(items) <= 1:
        return list(items)
    mid = len(items) // 2
    left = merge_sort(items[:mid], key=key, reverse=reverse)
    right = merge_sort(items[mid:], key=key, reverse=reverse)
    out: list[T] = []
    i = j = 0
    while i < len(left) and j < len(right):
        take_left = key(left[i]) >= key(right[j]) if reverse else key(left[i]) <= key(right[j])
        if take_left:
            out.append(left[i])
            i += 1
        else:
            out.append(right[j])
            j += 1
    out.extend(left[i:])
    out.extend(right[j:])
    return out
