import pytest
from unittest.mock import AsyncMock, patch

from app.database import get_db
from app.main import app
from app.models import Contractor


class FakeSession:
    def __init__(self):
        self._store: dict[str, Contractor | None] = {}
        self._next_id = 1

    async def scalar(self, stmt):
        return self._store.get("lookup")

    def add(self, obj):
        obj.id = self._next_id
        self._next_id += 1
        self._store["last_added"] = obj

    async def commit(self):
        pass

    async def refresh(self, obj):
        pass

    async def get(self, model, pk):
        return self._store.get(f"pk:{pk}")


@pytest.fixture(autouse=True)
def _override_db():
    session = FakeSession()

    async def override():
        yield session

    app.dependency_overrides[get_db] = override
    yield session
    app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_signup_returns_token(client, _override_db):
    resp = await client.post(
        "/api/auth/signup",
        json={"email": "a@b.com", "name": "Alice", "password": "secret123"},
    )
    assert resp.status_code == 201
    data = resp.json()
    assert "token" in data
    assert data["contractor"]["email"] == "a@b.com"
    assert data["contractor"]["name"] == "Alice"


@pytest.mark.asyncio
async def test_signup_duplicate_email(client, _override_db):
    _override_db._store["lookup"] = Contractor(
        id=1, email="a@b.com", name="Alice", password_hash="x"
    )
    resp = await client.post(
        "/api/auth/signup",
        json={"email": "a@b.com", "name": "Alice", "password": "secret123"},
    )
    assert resp.status_code == 409


@pytest.mark.asyncio
async def test_login_bad_password(client, _override_db):
    from passlib.hash import bcrypt as _bcrypt

    _override_db._store["lookup"] = Contractor(
        id=1, email="a@b.com", name="Alice", password_hash=_bcrypt.hash("right")
    )
    resp = await client.post(
        "/api/auth/login",
        json={"email": "a@b.com", "password": "wrong"},
    )
    assert resp.status_code == 401


@pytest.mark.asyncio
async def test_login_success(client, _override_db):
    from passlib.hash import bcrypt as _bcrypt

    _override_db._store["lookup"] = Contractor(
        id=1, email="a@b.com", name="Alice", password_hash=_bcrypt.hash("secret")
    )
    resp = await client.post(
        "/api/auth/login",
        json={"email": "a@b.com", "password": "secret"},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert "token" in data
    assert data["contractor"]["name"] == "Alice"
