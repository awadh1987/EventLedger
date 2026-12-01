import hashlib
import io
import os
import secrets
import tempfile
import uuid
import warnings
import zipfile
from decimal import Decimal

_TEST_DB = os.path.join(tempfile.gettempdir(), "eventledger_test_phase_h.db")
os.environ["DATABASE_URL"] = f"sqlite+aiosqlite:///{_TEST_DB}"
os.environ["APP_ENV"] = "test"
os.environ["DEBUG"] = "true"

from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio

from app.core.config import settings
from app.core.database import AsyncSessionLocal, engine
from app.core.security import create_access_token
from app.main import app
from app.models.base import Base
from app.models.tenant import SubscriptionTier, Tenant
from app.models.users import UserType
from app.routers.public_onboarding import seed_tenant_defaults

settings.DEBUG = True


@pytest_asyncio.fixture(scope="module", autouse=True)
async def setup_phase_h_db():
    assert "sqlite" in str(engine.url), f"Refusing test DDL on non-sqlite URL: {engine.url}"
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)
    yield
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
    await engine.dispose()
    if os.path.exists(_TEST_DB):
        os.remove(_TEST_DB)


@pytest.mark.asyncio
async def test_phase_h_public_releases_and_tenant_downloads(monkeypatch, tmp_path):
    from app.routers import releases as releases_mod

    if not (releases_mod._RELEASES_DIR / "EventLedger-Setup-3.0.0-x64.exe").is_file():
        # Code-Only Git checkouts exclude compiled .exe/.apk binaries; synthesize ephemeral test artifacts in OS tmp_path.
        exe_buf = bytearray(b"MZ" + b"\x00" * 0x7E + b"PE\x00\x00" + b"\x00" * 128)
        zip_bio = io.BytesIO()
        with zipfile.ZipFile(zip_bio, "w") as zf:
            zf.writestr("tauri.conf.json", '{"productName":"EventLedger"}')
            zf.writestr("release-manifest.json", '{"version":"3.0.0"}')
        (tmp_path / "EventLedger-Setup-3.0.0-x64.exe").write_bytes(bytes(exe_buf) + zip_bio.getvalue())

        apk_bio = io.BytesIO()
        with zipfile.ZipFile(apk_bio, "w") as zf:
            zf.writestr("AndroidManifest.xml", "<manifest package='com.eventledger.app'/>")
            zf.writestr("META-INF/MANIFEST.MF", "Manifest-Version: 1.0\r\n")
        (tmp_path / "EventLedger-Mobile-3.0.0.apk").write_bytes(apk_bio.getvalue())
        monkeypatch.setattr(releases_mod, "_RELEASES_DIR", tmp_path)

    slug = f"ph-rel-{uuid.uuid4().hex[:6]}"
    async with AsyncSessionLocal() as db:
        tenant = Tenant(
            name="قاعة الهنا | Hana Hall",
            slug=slug,
            subscription_tier=SubscriptionTier.PRO,
            currency="YER",
            tax_rate=Decimal("10.00"),
            max_halls=1,
            is_active=True,
        )
        db.add(tenant)
        await db.flush()
        await seed_tenant_defaults(db, tenant.id)
        await db.commit()

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        r_plat = await client.get("/api/v1/public/releases")
        assert r_plat.status_code == 200, r_plat.text
        d_plat = r_plat.json()
        assert d_plat["version"] == "3.0.0"
        assert d_plat["tenant_binding"] is None
        for plat in ("windows", "android"):
            art = d_plat["artifacts"][plat]
            assert art["size_bytes"] > 0
            assert len(art["sha256"]) == 64

        r_ten = await client.get(f"/api/v1/public/releases?tenant_slug={slug}")
        assert r_ten.status_code == 200, r_ten.text
        d_ten = r_ten.json()
        assert d_ten["tenant_binding"]["tenant_slug"] == slug
        assert f"tenant_slug={slug}" in d_ten["artifacts"]["windows"]["tenant_download_url"]
        assert f"tenant_slug={slug}" in d_ten["artifacts"]["android"]["tenant_download_url"]

        r_win = await client.get(f"/api/v1/public/releases/download/windows?tenant_slug={slug}")
        assert r_win.status_code == 200
        assert r_win.content.startswith(b"MZ")
        assert b"PE\x00\x00" in r_win.content[:0x200]
        assert f"EventLedger-{slug}-Setup-3.0.0-x64.exe" in r_win.headers.get("content-disposition", "")
        assert hashlib.sha256(r_win.content).hexdigest() == r_win.headers["x-artifact-sha256"]

        # Either a real compiled Tauri v2 NSIS installer or an appended ZIP bundle stub
        zip_offset = r_win.content.find(b"PK\x03\x04")
        if b"Nullsoft" in r_win.content and len(r_win.content) > 100_000:
            assert b"PE\x00\x00" in r_win.content[:0x400]
        else:
            assert zip_offset > 0
            with zipfile.ZipFile(io.BytesIO(r_win.content[zip_offset:]), "r") as zf:
                names = zf.namelist()
                assert "tauri.conf.json" in names
                assert "release-manifest.json" in names

        r_and = await client.get(f"/api/v1/public/releases/download/android?tenant_slug={slug}")
        assert r_and.status_code == 200
        assert r_and.headers.get("content-type", "").startswith("application/vnd.android.package-archive")
        assert r_and.content.startswith(b"PK")
        assert f"EventLedger-{slug}-Mobile-3.0.0.apk" in r_and.headers.get("content-disposition", "")
        assert hashlib.sha256(r_and.content).hexdigest() == r_and.headers["x-artifact-sha256"]
        with zipfile.ZipFile(io.BytesIO(r_and.content), "r") as zf:
            names = zf.namelist()
            assert "AndroidManifest.xml" in names
            assert "META-INF/MANIFEST.MF" in names

        r_bad = await client.get("/api/v1/public/releases/download/macos")
        assert r_bad.status_code == 404

    # 64-char hex JWT secret produces zero InsecureKeyLengthWarning warnings
    monkeypatch.setattr(settings, "JWT_SECRET", secrets.token_hex(32))
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        tok = create_access_token(uuid.uuid4(), None, UserType.SUPER_ADMIN)
        assert tok
        assert not any("InsecureKeyLengthWarning" in str(w.category.__name__) for w in caught)


def test_brand_png_icons_valid_and_compact():
    from pathlib import Path
    import struct

    brand_dir = Path(__file__).resolve().parents[2] / "web" / "public" / "brand"
    expected = {
        "eventledger-icon-512.png": (512, 512),
        "eventledger-icon-192.png": (192, 192),
        "apple-touch-icon.png": (180, 180),
    }
    for name, dims in expected.items():
        path = brand_dir / name
        assert path.is_file(), f"Missing brand icon: {path}"
        data = path.read_bytes()
        assert 0 < len(data) < 64_000
        assert data.startswith(b"\x89PNG\r\n\x1a\n")
        assert data[12:16] == b"IHDR"
        width, height = struct.unpack(">II", data[16:24])
        assert (width, height) == dims
