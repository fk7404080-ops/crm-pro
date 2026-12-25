from __future__ import annotations

from abc import ABC
from typing import Generic, Optional, TypeVar

from .data_structures import AVLTree, HashTable, Trie
from .errors import ConflictError, NotFoundError
from .models import Entity, Role, User

T = TypeVar("T", bound=Entity)

class Repository(Generic[T], ABC):
    entity_name = "Item"

    def __init__(self) -> None:
        self._items: dict[int, T] = {}
        self._next_id = 1

    def next_id(self) -> int:
        val = self._next_id
        self._next_id += 1
        return val

    def peek_next_id(self) -> int:
        return self._next_id

    def restore_next_id(self, value: int) -> None:
        self._next_id = max(self._next_id, value)

    def get(self, item_id: int, include_deleted: bool = False) -> Optional[T]:
        item = self._items.get(int(item_id))
        if item is None:
            return None
        if item.is_deleted and not include_deleted:
            return None
        return item

    def require(self, item_id: int, include_deleted: bool = False) -> T:
        item = self.get(item_id, include_deleted=include_deleted)
        if item is None:
            raise NotFoundError(f"{self.entity_name} not found.")
        return item

    def add(self, item: T) -> T:
        self._items[item.id] = item
        self._on_add(item)
        self.restore_next_id(item.id + 1)
        return item

    def remove(self, item_id: int) -> T:
        item = self.require(item_id, include_deleted=True)
        del self._items[item.id]
        self._on_remove(item)
        return item

    def soft_delete(self, item_id: int) -> T:
        item = self.require(item_id)
        item.soft_delete()
        self._on_soft_delete(item)
        return item

    def restore_item(self, item_id: int) -> T:
        item = self.require(item_id, include_deleted=True)
        if not item.is_deleted:
            return item
        item.restore()
        self._on_restore(item)
        return item

    def all(self, include_deleted: bool = False) -> list[T]:
        if include_deleted:
            return list(self._items.values())
        return [i for i in self._items.values() if not i.is_deleted]

    def deleted(self) -> list[T]:
        return [i for i in self._items.values() if i.is_deleted]

    def __len__(self) -> int:
        return len(self.all())

    def _on_add(self, item: T) -> None: ...
    def _on_remove(self, item: T) -> None: ...
    def _on_soft_delete(self, item: T) -> None: ...
    def _on_restore(self, item: T) -> None: ...

class UserRepository(Repository[User]):
    entity_name = "User"

    def __init__(self) -> None:
        super().__init__()
        self._by_email: HashTable[str, User] = HashTable()
        self._by_name: AVLTree[tuple[str, int], User] = AVLTree()
        self._names = Trie()

    def create(
        self,
        name: str,
        email: str,
        password_hash: str,
        business_id: int = 0,
        role: Role = Role.EMPLOYEE,
        permissions: Optional[dict[str, bool]] = None,
        employee_code: str = "",
        username: str = "",
        department: str = "",
        job_title: str = "",
        phone: str = "",
    ) -> User:
        clean_email = email.strip().lower()
        if self.by_email(clean_email, include_deleted=True) is not None:
            raise ConflictError("This email is already registered.")
        return self.add(
            User(
                self.next_id(),
                name.strip(),
                clean_email,
                password_hash,
                business_id,
                role,
                permissions or {},
                employee_code=employee_code,
                username=username,
                department=department,
                job_title=job_title,
                phone=phone,
            )
        )

    def by_email(self, email: str, include_deleted: bool = False) -> Optional[User]:
        user = self._by_email.get(email.strip().lower())
        if user is None:
            return None
        if user.is_deleted and not include_deleted:
            return None
        return user

    def sorted_by_name(self, include_deleted: bool = False) -> list[User]:
        items = self._by_name.values()
        return items if include_deleted else [u for u in items if not u.is_deleted]

    def search_prefix(self, prefix: str) -> list[User]:
        return [self._items[i] for i in sorted(set(self._names.search_prefix(prefix))) if i in self._items and not self._items[i].is_deleted]

    def _rebuild_trie(self) -> None:
        self._names = Trie()
        for remaining in self._items.values():
            if not remaining.is_deleted:
                self._names.insert(remaining.name, remaining.id)

    def _on_add(self, user: User) -> None:
        self._by_email.put(user.email, user)
        if not user.is_deleted:
            self._by_name.insert((user.name.lower(), user.id), user)
            self._names.insert(user.name, user.id)

    def _on_remove(self, user: User) -> None:
        self._by_email.remove(user.email)
        self._by_name.delete((user.name.lower(), user.id))
        self._rebuild_trie()

    def _on_soft_delete(self, user: User) -> None:
        self._by_name.delete((user.name.lower(), user.id))
        self._rebuild_trie()

    def _on_restore(self, user: User) -> None:
        self._by_name.insert((user.name.lower(), user.id), user)
        self._names.insert(user.name, user.id)
