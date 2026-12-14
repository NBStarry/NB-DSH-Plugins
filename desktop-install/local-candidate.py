#!/usr/bin/env python3
"""Build a local macOS arm64 Desktop candidate without invoking old build.sh/pipeline.sh.

The candidate worktree is read-only to `check`; `build` requires a writable, exclusive
worktree at the same commit. Packaging runs the repository's own package entry, which
includes its built-in packaged-host smoke. This wrapper only adds preflight, artifact
verification, ZIP hashing, and provenance.

Build intermediates (`.desktop-build`) remain under the worktree, as required by the
upstream package-target; `--scratch-root` holds private run logs and the staged ZIP.
Capacity probes therefore include the worktree volume.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import platform
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import posixpath
from urllib.parse import urlsplit
from pathlib import Path

EXIT_OK = 0
EXIT_PREFLIGHT = 2
EXIT_BUILD = 3
EXIT_INTERRUPT = 130

TARGET = "mac-arm64"
BUNDLE_ID = "com.deepseek.harness"
CUA_BUNDLE_ID = BUNDLE_ID + ".computer-use"
CUA_APP_NAME = "DSH Computer Use.app"
CUA_NATIVE_SOURCE = Path("packages/computer-use/cua-macos/native")
CUA_HELPER_ROOT = Path("Contents/Resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh-cua-macos/native/bin/darwin-arm64")
MIN_NODE = (24, 22, 3)
ICONS_ARCHIVE = Path("icons@1.2.3/icons-bundle.tar.gz")
# Pinned by electron-builder 26.17's app-builder-lib/out/toolsets/icons.js.
ICONS_ARCHIVE_SHA256 = "4e5bb546c9d3ab0c2bbacc22857467bf415f742a34c2be9dd138779d2fc066f9"
BUILDER_CACHE_PACKAGE_JSON = b'{"type":"commonjs"}\n'
LOOPBACK_NO_PROXY = "127.0.0.1,localhost,::1"
RUN_PREFIX = "r"
RUN_TMP = "t"
DARWIN_SOCKET_PATH_BYTES = 103
SYSTEM_RESERVE_GIB = 8
KNOWN_PHASE_GIB = 4.82
# Conservative floor: unknown App/aggregation/ZIP/cache peak, not a user override.
MIN_FREE_GIB = 20
MIN_FREE_GIB_FLOOR = 20
SURGE_FLOOR_GIB = 8
GIB = 1024 ** 3


class PreflightError(RuntimeError):
    """Input, resource, or exclusivity condition is not safe to build."""


def error(message: str) -> None:
    print(f"local-candidate: {message}", file=sys.stderr)


def clean_env(extra: dict | None = None) -> dict:
    """No inherited DSH/profile/auth/tool overrides; Git also disables user/system config."""
    env = {
        "PATH": "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin",
        "HOME": "/var/empty",
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
        "GIT_OPTIONAL_LOCKS": "0",
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_CONFIG_GLOBAL": "/dev/null",
        "GIT_CONFIG_SYSTEM": "/dev/null",
        "GIT_TERMINAL_PROMPT": "0",
    }
    if extra:
        env.update(extra)
    return env


def run_git(worktree: Path, *args: str, check: bool = True) -> str:
    result = subprocess.run(
        ["/usr/bin/git", "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", "-C", str(worktree), *args],
        env=clean_env(), text=True, capture_output=True,
    )
    if check and result.returncode != 0:
        raise PreflightError(f"git {' '.join(args)} failed: {result.stderr.strip() or result.returncode}")
    return result.stdout.strip()


def resolved_dir(value: str, label: str) -> Path:
    path = Path(value).expanduser()
    if not path.is_absolute():
        raise PreflightError(f"{label} must be absolute: {value}")
    try:
        return path.resolve(strict=True)
    except FileNotFoundError:
        raise PreflightError(f"{label} does not exist: {path}") from None


def existing_volume(path: Path) -> Path:
    """Return the nearest existing parent for a new output path, without creating it."""
    current = path
    while not current.exists():
        if current == current.parent:
            raise PreflightError(f"no existing parent for output: {path}")
        current = current.parent
    return current


def assert_private_target(path: Path, label: str) -> None:
    """Reject write targets in daily-user/profile/application directories or via symlinks."""
    raw = Path(path).expanduser()
    if not raw.is_absolute():
        raise PreflightError(f"{label} must be absolute: {raw}")
    import pwd
    homes = {Path.home().resolve(), Path(pwd.getpwuid(os.getuid()).pw_dir).resolve()}
    if ".." in raw.parts or raw in homes or raw == Path("/"):
        raise PreflightError(f"{label} is not a dedicated path: {raw}")
    forbidden = [Path("/Applications"), Path("/System"), Path("/Library")]
    forbidden += [home / name for home in homes for name in (".dsh", "Library", "dsh-builds", ".ssh", ".config", "Applications")]
    resolved = raw.resolve()
    for base in forbidden:
        if raw == base or base in raw.parents or resolved == base or base in resolved.parents:
            raise PreflightError(f"{label} may not be under {base}: {raw}")
    current = raw
    while current != current.parent:
        if current.is_symlink():
            raise PreflightError(f"{label} must not contain symlinks: {current}")
        current = current.parent


def assert_disjoint(paths: dict[str, Path]) -> None:
    items = list(paths.items())
    for i, (an, a) in enumerate(items):
        for bn, b in items[i + 1:]:
            try:
                if a == b or a in b.parents or b in a.parents:
                    raise PreflightError(f"{an} and {bn} must not be ancestors of each other: {a} / {b}")
            except ValueError:
                continue


def validate_output(path: Path) -> None:
    assert_private_target(path, "--output")
    if path.suffix != ".zip":
        raise PreflightError(f"--output must end in .zip: {path}")
    if os.path.lexists(path):
        raise PreflightError(f"output already exists; refusing to clobber: {path}")
    if path.parent.exists():
        raise PreflightError(f"output parent must be a new directory, not existing: {path.parent}")
    if path.parent.is_symlink():
        raise PreflightError(f"output parent must not be a symlink: {path.parent}")
    parent = existing_volume(path.parent)
    if not os.access(parent, os.W_OK):
        raise PreflightError(f"output parent is not writable: {parent}")
    if path == parent:
        raise PreflightError("--output must name a file, not an existing directory")


def validate_private_dir(path: Path, label: str, must_exist: bool) -> None:
    if not path.is_absolute():
        raise PreflightError(f"{label} must be absolute: {path}")
    if must_exist and not path.is_dir():
        raise PreflightError(f"{label} is missing: {path}")
    if path.exists():
        st = os.stat(path)
        if st.st_uid != os.getuid():
            raise PreflightError(f"{label} is not owned by the current user: {path}")
        if st.st_mode & 0o022:
            raise PreflightError(f"{label} must not be group/world-writable: {path}")


def propagate_walk_error(error: OSError) -> None:
    raise error


def builder_cache_package(cache: Path, create: bool = False) -> None:
    # The pinned icon tool is CommonJS even when the cache sits inside an ESM checkout.
    manifest = cache / "package.json"
    if os.path.lexists(manifest):
        st = manifest.lstat()
        if (not stat.S_ISREG(st.st_mode) or st.st_size != len(BUILDER_CACHE_PACKAGE_JSON)
                or manifest.read_bytes() != BUILDER_CACHE_PACKAGE_JSON):
            raise PreflightError(f"unexpected Electron Builder cache package.json: {manifest}")
    elif create:
        fd = os.open(manifest, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "wb") as stream:
            stream.write(BUILDER_CACHE_PACKAGE_JSON)


def inspect_electron_builder_cache(cache_root: Path) -> dict:
    cache = cache_root / "electron-builder"
    if cache.is_symlink():
        raise PreflightError(f"electron-builder cache must not be a symlink: {cache}")
    icons = None
    if os.path.lexists(cache):
        validate_private_dir(cache, "electron-builder cache", must_exist=True)
        for directory, dirs, files in os.walk(cache, onerror=propagate_walk_error):
            for name in dirs + files:
                path = Path(directory) / name
                st = path.lstat()
                if stat.S_ISLNK(st.st_mode):
                    raise PreflightError(f"electron-builder cache must not contain symlinks: {path}")
                if (st.st_uid != os.getuid() or st.st_mode & 0o022 or not (
                    stat.S_ISDIR(st.st_mode) or (stat.S_ISREG(st.st_mode) and st.st_nlink == 1)
                )):
                    raise PreflightError(f"electron-builder cache entry is not private: {path}")
        builder_cache_package(cache)
        archive = cache / ICONS_ARCHIVE
        if os.path.lexists(archive):
            if not archive.is_file() or sha256_file(archive) != ICONS_ARCHIVE_SHA256:
                raise PreflightError(f"electron-builder icons archive SHA-256 mismatch: {archive}")
            icons = {"path": str(archive), "sha256": ICONS_ARCHIVE_SHA256}
    return {"path": str(cache), "iconsArchive": icons}


def validate_proxy(proxy: str | None) -> str | None:
    if proxy is None:
        return None
    match = re.fullmatch(r"http://(?:127\.0\.0\.1|localhost):([0-9]{1,5})", proxy)
    if not match or not 1 <= int(match[1]) <= 65535:
        raise PreflightError("--proxy must be http://127.0.0.1:PORT or http://localhost:PORT (1..65535, no credentials or URL suffix)")
    return proxy


def check_worktree(worktree: Path, commit: str) -> str:
    if worktree.is_symlink() or not worktree.is_dir():
        raise PreflightError(f"--worktree must be a real directory: {worktree}")
    top = Path(run_git(worktree, "rev-parse", "--show-toplevel")).resolve()
    if top != worktree:
        raise PreflightError(f"--worktree is not a Git top level: {worktree}")
    if not re.fullmatch(r"[0-9a-f]{40}", commit):
        raise PreflightError("--commit must be a full lowercase 40-character SHA")
    actual = run_git(worktree, "rev-parse", "HEAD")
    if actual != commit:
        raise PreflightError(f"HEAD {actual} does not match --commit {commit}")
    if run_git(worktree, "status", "--porcelain=v1", "--untracked-files=normal"):
        raise PreflightError("worktree has tracked changes; refuse a non-exclusive source")
    return top


def product_manifest(worktree: Path) -> dict:
    path = worktree / "apps/desktop/package.json"
    try:
        return json.loads(path.read_text())
    except (OSError, json.JSONDecodeError) as exc:
        raise PreflightError(f"cannot read {path}: {exc}") from exc


def validate_version(version: str, product: str) -> str:
    prefix = product if "-" in product else product + "-test"
    if not product or not re.fullmatch(rf"{re.escape(prefix)}\.local\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)", version):
        raise PreflightError(f"--version must be {prefix}.local.<x>.<y>: {version}")
    return version


def tool_version(path: Path, label: str) -> tuple[str, tuple[int, ...]]:
    if not path.is_file() or not os.access(path, os.X_OK):
        raise PreflightError(f"{label} is not an executable file: {path}")
    result = subprocess.run([str(path), "--version"], text=True, capture_output=True, env=clean_env())
    if result.returncode != 0:
        raise PreflightError(f"{label} --version failed")
    raw = result.stdout.strip().splitlines()[0] if result.stdout.strip() else ""
    match = re.search(r"(\d+)\.(\d+)\.(\d+)", raw)
    if not match:
        raise PreflightError(f"{label} version is unreadable")
    return raw, tuple(int(x) for x in match.groups())


def swift_environment(toolchain: dict) -> dict:
    return {"EXTERNAL_TOOLCHAINS_DIR": str(Path(toolchain["path"]).parent),
            "TOOLCHAINS": toolchain["bundleId"]}


def probe_swift(toolchain: dict, env: dict) -> str:
    def xcrun(*args: str) -> str:
        try:
            result = subprocess.run(["/usr/bin/xcrun", *args], env=env, capture_output=True, text=True, timeout=60)
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise PreflightError(f"Swift toolchain probe failed: {exc}") from exc
        if result.returncode != 0 or not result.stdout.strip():
            raise PreflightError(f"xcrun {' '.join(args)} failed: {result.stderr.strip() or result.returncode}")
        return result.stdout.strip()

    selected = Path(xcrun("--find", "swift"))
    expected = Path(toolchain["path"]) / "usr/bin/swift"
    if not selected.is_absolute() or selected.resolve() != expected.resolve():
        raise PreflightError(f"xcrun selected {selected}, expected {expected}")
    version = xcrun("swift", "--version").splitlines()[0]
    if not re.match(r"^(?:Apple )?Swift version [0-9]+[.][0-9]+", version):
        raise PreflightError(f"unrecognized Swift version: {version}")
    return version


def validate_swift_toolchain(value: str, scratch: Path | None) -> dict:
    from xml.parsers.expat import ExpatError
    root = Path(value).expanduser()
    assert_private_target(root, "--swift-toolchain")
    validate_private_dir(root, "--swift-toolchain", must_exist=True)
    if root.suffix != ".xctoolchain":
        raise PreflightError("--swift-toolchain must be a .xctoolchain directory")
    info = root / "Info.plist"
    if info.is_symlink() or not info.is_file():
        raise PreflightError(f"missing or linked Swift toolchain Info.plist: {info}")
    try:
        bundle = plist_value(info, "CFBundleIdentifier")
    except (OSError, RuntimeError, ValueError, ExpatError) as exc:
        raise PreflightError(f"invalid Swift toolchain Info.plist: {exc}") from exc
    if not re.fullmatch(r"[A-Za-z0-9-]+(?:[.][A-Za-z0-9-]+)+", bundle):
        raise PreflightError("invalid Swift toolchain CFBundleIdentifier")
    swift = root / "usr/bin/swift"
    if not swift.is_file() or not os.access(swift, os.X_OK) or root not in swift.resolve().parents:
        raise PreflightError(f"missing, non-executable or external Swift driver: {swift}")
    result = {"path": str(root), "bundleId": bundle}
    env = clean_env({"CFFIXED_USER_HOME": "/var/empty", "TMPDIR": str(scratch or "/var/empty"),
                     **swift_environment(result)})
    result["version"] = probe_swift(result, env)
    return result


def validate_toolchain(args: argparse.Namespace, worktree: Path) -> dict:
    node = resolved_dir(args.node, "--node") if args.node else shutil.which("node")
    if not node:
        raise PreflightError("--node is required (or a Node 24.22.3+ executable on PATH)")
    node_path = Path(node).resolve(strict=True)
    node_raw, node_ver = tool_version(node_path, "node")
    if node_ver[0] != MIN_NODE[0] or node_ver < MIN_NODE or node_raw != "v" + ".".join(map(str, node_ver)):
        raise PreflightError(f"Node 24.22.3+ on the 24.x release line required, found {node_raw}")

    pnpm = args.pnpm
    if pnpm:
        pnpm_path = resolved_dir(pnpm, "--pnpm")
    else:
        candidate = worktree / "node_modules/pnpm/bin/pnpm.mjs"
        if not candidate.is_file():
            raise PreflightError("--pnpm is required; candidate pnpm.mjs is not available")
        pnpm_path = candidate.resolve()
    if not pnpm_path.is_file():
        raise PreflightError(f"pnpm entry is missing: {pnpm_path}")
    product = product_manifest(worktree)
    root_path = worktree / "package.json"
    manager = json.loads(root_path.read_text()).get("packageManager", "") if root_path.is_file() else ""
    match = re.fullmatch(r"pnpm@(\d+\.\d+\.\d+)", manager)
    if not match:
        raise PreflightError(f"candidate root packageManager pin is required: {manager!r}")
    pnpm_version = match.group(1)
    if not pnpm_version.startswith("11."):
        raise PreflightError(f"pnpm 11 required, candidate pins {pnpm_version}")

    if args.headers:
        headers = resolved_dir(args.headers, "--headers")
    else:
        candidates = [
            Path(node_path).parent.parent / "include/node",
            Path.home() / ".cache/node-gyp" / f"{node_ver[0]}.{node_ver[1]}.{node_ver[2]}" / "include/node",
        ]
        headers = next((p.resolve() for p in candidates if (p / "node.h").is_file()), None)
        if headers is None:
            raise PreflightError("Node development headers not found; pass --headers (no download)")
    for required in ("node.h", "node_api.h", "node_version.h", "config.gypi"):
        if not (headers / required).is_file():
            raise PreflightError(f"headers missing {headers / required}")
    header_version = f"{node_ver[0]}.{node_ver[1]}.{node_ver[2]}"
    text = (headers / "node_version.h").read_text(errors="ignore")
    for macro, expected in (
        ("NODE_MAJOR_VERSION", node_ver[0]),
        ("NODE_MINOR_VERSION", node_ver[1]),
        ("NODE_PATCH_VERSION", node_ver[2]),
    ):
        match = re.search(rf"#define\s+{macro}\s+(\d+)", text)
        if not match or int(match.group(1)) != expected:
            raise PreflightError(f"headers {macro} does not match Node {header_version}")
    node_dir = str(headers.parent.parent) if headers.name == "node" and headers.parent.name == "include" else str(headers.parent)
    return {
        "node": node_raw,
        "nodePath": str(node_path),
        "pnpm": pnpm_version,
        "pnpmPin": pnpm_version if manager else None,
        "pnpmPath": str(pnpm_path),
        "headers": str(headers),
        "nodeDir": node_dir,
        "nodeBits": node_ver,
    }


def volume_key(path: Path) -> tuple[int, str]:
    st = os.stat(path)
    return st.st_dev, str(path)


def check_capacity(paths: list[Path], minimum_gib: float) -> dict:
    if not math.isfinite(minimum_gib) or minimum_gib < MIN_FREE_GIB_FLOOR:
        raise PreflightError(f"--min-free-gib must be >= {MIN_FREE_GIB_FLOOR} GiB (no ignore switch)")
    volumes: dict[int, tuple[str, int]] = {}
    for path in paths:
        probe = path if path.exists() else existing_volume(path)
        key, label = volume_key(probe)
        if key not in volumes:
            volumes[key] = (label, shutil.disk_usage(probe).free)
    failures = []
    for key, (label, free) in volumes.items():
        required = int(minimum_gib * GIB)
        if free < required:
            failures.append(f"{label}: free {free / GIB:.2f} GiB < required {minimum_gib:g} GiB")
    if failures:
        raise PreflightError("capacity NO-GO: " + "; ".join(failures))
    return {label: {"freeGiB": round(free / GIB, 2), "requiredGiB": minimum_gib} for _, (label, free) in volumes.items()}


def check_scratch_socket(scratch: Path) -> None:
    # mkdtemp adds eight random characters; tsx 4.23 uses tsx-<euid>/<pid>.pipe.
    socket = scratch / (RUN_PREFIX + "0" * 8) / RUN_TMP / f"tsx-{os.geteuid()}" / "999999.pipe"
    length = len(os.fsencode(socket))
    if length > DARWIN_SOCKET_PATH_BYTES:
        raise PreflightError(f"--scratch-root is too long for the macOS tsx socket ({length} > {DARWIN_SOCKET_PATH_BYTES} bytes); use a shorter real private path: {scratch}")


def cua_native_source(worktree: Path) -> Path:
    native_root = worktree / CUA_NATIVE_SOURCE
    script = native_root / "build_app.py"
    output = native_root / "bin"
    assert_private_target(script, "CUA native build script")
    if not script.is_file():
        raise PreflightError(f"candidate CUA native build script is missing: {script}")
    if os.path.lexists(output):
        raise PreflightError(f"refusing stale/shared CUA native output: {output}")
    return native_root


def check_exclusive(args: argparse.Namespace, build: bool) -> tuple[Path, dict]:
    proxy = validate_proxy(args.proxy)
    for label, supplied in (("--worktree", args.worktree), ("--scratch-root", args.scratch_root), ("--cache-root", args.cache_root)):
        if supplied and (build or label != "--worktree"):
            assert_private_target(Path(supplied), label)
    worktree = resolved_dir(args.worktree, "--worktree")
    top = check_worktree(worktree, args.commit)
    product = product_manifest(top)
    version = validate_version(args.version, product.get("version", ""))
    if version == product.get("version"):
        raise PreflightError("--version must be a local build version")
    if not (top / "pnpm-lock.yaml").is_file():
        raise PreflightError("candidate pnpm-lock.yaml is missing")
    if not (top / "node_modules").is_dir() or not (top / "apps/desktop/node_modules").is_dir():
        raise PreflightError("candidate dependencies are not installed; this tool never installs")
    if build:
        for directory in (top / "node_modules", top / "apps/desktop/node_modules"):
            assert_private_target(directory, "source dependencies")
        for path in (top / ".env", top / ".env.local", top / "apps/desktop/.env", top / "apps/desktop/.env.local"):
            if os.path.lexists(path):
                raise PreflightError(f"refuse a source worktree containing a local environment file: {path}")
    if build and not os.access(top, os.W_OK):
        raise PreflightError("build requires a writable private worktree; read-only candidates are check-only")
    if build and (top / ".git").is_dir():
        raise PreflightError("refuse to build in a main Git checkout; use an isolated worktree")
    built = top / "apps/desktop/.desktop-build"
    if build and os.path.lexists(built):
        raise PreflightError(f"refusing stale/shared build output: {built}")

    output = None
    if args.output:
        output = Path(args.output).expanduser()
        if not output.is_absolute():
            raise PreflightError("--output must be absolute")
        validate_output(output)
    elif build:
        raise PreflightError("--output is required for build")

    scratch_root = None
    if args.scratch_root:
        scratch_root = resolved_dir(args.scratch_root, "--scratch-root")
        validate_private_dir(scratch_root, "--scratch-root", must_exist=True)
        check_scratch_socket(scratch_root)
    elif build:
        raise PreflightError("--scratch-root is required for build; final --output may be an ignored local-packages directory")

    if args.cache_root:
        cache_root = resolved_dir(args.cache_root, "--cache-root")
    else:
        cache_root = None
    if build and cache_root is None:
        raise PreflightError("--cache-root is required for build")
    electron_builder_cache = None
    if cache_root is not None:
        validate_private_dir(cache_root, "--cache-root", must_exist=True)
        electron_builder_cache = inspect_electron_builder_cache(cache_root)
        for required in ("pnpm-store", "downloads"):
            path = cache_root / required
            assert_private_target(path, "private cache directory")
            if not path.is_dir() or not any(path.iterdir()):
                raise PreflightError(f"cache is not prepared (empty): {path}")
        electron_pkg = top / "apps/desktop/node_modules/electron/package.json"
        if not electron_pkg.is_file():
            raise PreflightError("candidate electron package metadata is missing")
        electron_version = json.loads(electron_pkg.read_text()).get("version")
        checksums_path = top / "apps/desktop/node_modules/electron/checksums.json"
        try:
            checksums = json.loads(checksums_path.read_text())
        except (OSError, json.JSONDecodeError) as exc:
            raise PreflightError(f"Electron checksums are unavailable: {checksums_path}: {exc}")
        archive_name = f"electron-v{electron_version}-darwin-arm64.zip"
        expected_sha = checksums.get(archive_name)
        if not isinstance(expected_sha, str) or not re.fullmatch(r"[0-9a-f]{64}", expected_sha):
            raise PreflightError(f"Electron checksum missing for {archive_name}")
        url = f"https://github.com/electron/electron/releases/download/v{electron_version}/{archive_name}"
        parsed = urlsplit(url)
        url_dir = f"{parsed.scheme}://{parsed.netloc}{posixpath.dirname(parsed.path)}"
        cache_dir = hashlib.sha256(url_dir.encode()).hexdigest()
        electron_cache = cache_root / "downloads" / cache_dir / archive_name
        if not electron_cache.is_file():
            raise PreflightError(
                f"Electron {electron_version} cache is missing at {electron_cache}; package runtime would try to download"
            )
        electron_sha = sha256_file(electron_cache)
        if electron_sha != expected_sha:
            raise PreflightError(f"Electron cache SHA-256 mismatch for {archive_name}")
        primary_lock = json.loads((top / "scripts/primary-runtime/lock.json").read_text())
        expected_primary = [primary_lock["targets"]["mac-arm64"]["nodeSha256"], primary_lock["targets"]["mac-arm64"]["pythonSha256"]]
        expected_primary += [wheel["sha256"] for wheel in primary_lock["targets"]["mac-arm64"].get("wheels", [])]
        expected_primary += [wheel["sha256"] for wheel in primary_lock.get("wheels", [])]
        missing_primary = [name for name in expected_primary if not (cache_root / "downloads" / name).is_file()]
        if missing_primary:
            raise PreflightError("primary-runtime cache missing files: " + ", ".join(missing_primary))

    if build:
        plain_provenance = Path(f"{output}.provenance.json")
        provenance = Path(args.provenance).expanduser() if args.provenance else plain_provenance
        if provenance != plain_provenance:
            raise PreflightError("--provenance is fixed to OUT.zip.provenance.json")
        if provenance == output:
            raise PreflightError("--provenance must differ from --output")
        if not provenance.is_absolute():
            raise PreflightError("--provenance must be absolute")
        if os.path.lexists(provenance):
            raise PreflightError(f"provenance already exists; refusing to clobber: {provenance}")
        if provenance.parent.exists() and not os.access(provenance.parent, os.W_OK):
            raise PreflightError(f"provenance parent is not writable: {provenance.parent}")
        if not provenance.parent.exists() and not os.access(existing_volume(provenance.parent), os.W_OK):
            raise PreflightError(f"provenance parent is not writable: {provenance.parent}")

    resources = {"worktree": top}
    if scratch_root is not None:
        resources["scratch"] = scratch_root
    if cache_root is not None:
        resources["cache"] = cache_root
    # Provenance and checksum belong inside the delivery directory, not to separate roots.
    assert_disjoint({**resources, **({"output": output.parent} if output is not None else {})})
    capacity = check_capacity(list(resources.values()), args.min_free_gib)
    tools = validate_toolchain(args, top)
    swift_path = getattr(args, "swift_toolchain", None)
    swift = validate_swift_toolchain(swift_path, scratch_root) if swift_path is not None else None
    if args.include_cua:
        cua_native_source(top)
    return top, {
        "worktree": str(top),
        "commit": args.commit,
        "version": version,
        "productVersion": product.get("version"),
        "lockSha256": hashlib.sha256((top / "pnpm-lock.yaml").read_bytes()).hexdigest(),
        "tools": tools,
        **({"swiftToolchain": swift} if swift else {}),
        "electronCache": {"path": str(electron_cache), "sha256": electron_sha} if cache_root else None,
        "electronBuilderCache": electron_builder_cache,
        "includeCua": args.include_cua,
        "loopbackProxy": proxy,
        "output": str(output) if output else None,
        "scratchRoot": str(scratch_root) if scratch_root else None,
        "capacity": capacity,
    }


def private_env(run_root: Path, cache_root: Path, node_dir: str, node_bin: str, *,
                proxy: str | None = None, swift_toolchain: dict | None = None) -> dict:
    proxy = validate_proxy(proxy)
    home = run_root / "home"
    tmp = run_root / RUN_TMP
    builder_cache = cache_root / "electron-builder"
    for directory in (home, tmp, builder_cache):
        directory.mkdir(mode=0o700, exist_ok=True)
    assert_private_target(builder_cache, "electron-builder cache")
    validate_private_dir(builder_cache, "electron-builder cache", must_exist=True)
    builder_cache_package(builder_cache, create=True)
    env = {
        "PATH": f"{node_bin}:/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin",
        "HOME": str(home),
        "CFFIXED_USER_HOME": str(home),
        "CLANG_MODULE_CACHE_PATH": str(run_root / "cua-clang-cache"),
        "SWIFTPM_MODULECACHE_OVERRIDE": str(run_root / "cua-clang-cache"),
        "TMPDIR": str(tmp),
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
        "USER": os.environ.get("USER", "builder"),
        "LOGNAME": os.environ.get("LOGNAME", os.environ.get("USER", "builder")),
        "SHELL": "/bin/sh",
        "CI": "1",
        "DSH_DESKTOP_PACKAGE_CACHE_DIR": str(cache_root),
        "ELECTRON_BUILDER_CACHE": str(builder_cache),
        "DSH_DESKTOP_TARGET_PLATFORM": "darwin",
        "DSH_DESKTOP_TARGET_ARCH": "arm64",
        "DSH_DESKTOP_UNSIGNED": "1",
        "CSC_IDENTITY_AUTO_DISCOVERY": "false",
        "npm_config_cache": str(cache_root),
        "npm_config_nodedir": node_dir,
        "npm_config_offline": "true",
        "npm_config_audit": "false",
        "npm_config_fund": "false",
        "npm_config_update_notifier": "false",
    }
    if swift_toolchain is not None:
        env.update(swift_environment(swift_toolchain))
    if proxy is not None:
        env.update(dict.fromkeys(("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy",
                                 "GLOBAL_AGENT_HTTP_PROXY", "GLOBAL_AGENT_HTTPS_PROXY"), proxy))
        env.update(dict.fromkeys(("NO_PROXY", "no_proxy", "GLOBAL_AGENT_NO_PROXY"), LOOPBACK_NO_PROXY))
        env.update(NODE_USE_ENV_PROXY="1", ELECTRON_GET_USE_PROXY="true")
    return env


def stage_node(node: Path, headers: Path, run_root: Path) -> tuple[Path, Path | None]:
    node = node.resolve(strict=True)
    # The native addon resolves headers relative to process.execPath, not npm_config_nodedir.
    if (node.parent.parent / "include/node/node_api.h").is_file():
        return node, None
    headers = headers.resolve(strict=True)
    if not (headers / "node_api.h").is_file():
        raise PreflightError(f"headers missing {headers / 'node_api.h'}")
    prefix = run_root / "node-prefix"
    prefix.mkdir(mode=0o700)
    (prefix / "bin").mkdir(mode=0o700)
    (prefix / "include").mkdir(mode=0o700)
    staged = prefix / "bin/node"
    expected = sha256_file(node)
    with node.open("rb") as source, staged.open("xb") as destination:
        shutil.copyfileobj(source, destination, length=1024 * 1024)
    if sha256_file(staged) != expected or sha256_file(node) != expected:
        raise PreflightError("staged Node executable SHA-256 mismatch")
    staged.chmod(0o755)
    (prefix / "include/node").symlink_to(headers, target_is_directory=True)
    return staged, prefix


def run_checked(command: list[str], cwd: Path, env: dict, log: Path, guard=None) -> None:
    with log.open("ab") as stream:
        process = subprocess.Popen(
            command, cwd=cwd, env=env, stdout=stream, stderr=subprocess.STDOUT,
            # Preserve private cache permissions even under a group-writable caller umask.
            start_new_session=True, umask=0o077,
        )
        try:
            while True:
                try:
                    code = process.wait(timeout=2)
                    break
                except subprocess.TimeoutExpired:
                    if guard is not None:
                        guard()
        except BaseException:
            try:
                os.killpg(process.pid, 15)
                process.wait(timeout=10)
            except (ProcessLookupError, subprocess.TimeoutExpired):
                try:
                    os.killpg(process.pid, 9)
                except ProcessLookupError:
                    pass
            raise
    if code != 0:
        raise RuntimeError(f"command exited {code}: {' '.join(command[:4])}...")


def plist_value(plist: Path, key: str) -> str:
    import plistlib
    with plist.open("rb") as stream:
        data = plistlib.load(stream)
    value = data.get(key) if isinstance(data, dict) else None
    if not isinstance(value, str):
        raise RuntimeError(f"Info.plist {key} is missing or not a string")
    return value


def artifacts_directory(worktree: Path, node: str) -> Path:
    code = (
        "import {desktopArtifactOutput,desktopTargetBuildPaths} from "
        "'./apps/desktop/scripts/desktop-build-paths.mjs';"
        "const p=desktopTargetBuildPaths('mac-arm64');"
        "process.stdout.write(desktopArtifactOutput(p,{unsigned:true,skipNotarization:false}).directory)"
    )
    result = subprocess.run([node, "--input-type=module", "-e", code], cwd=worktree, env=clean_env({
        "DSH_DESKTOP_TARGET_PLATFORM": "darwin", "DSH_DESKTOP_TARGET_ARCH": "arm64",
    }), text=True, capture_output=True)
    if result.returncode != 0:
        raise RuntimeError(f"cannot resolve candidate artifact directory: {result.stderr.strip()}")
    return Path(result.stdout.strip())


def find_app(worktree: Path, node: str) -> Path:
    root = artifacts_directory(worktree, node)
    apps = sorted(root.glob("mac-arm64/DeepSeek Harness.app"))
    if len(apps) != 1:
        raise RuntimeError(f"expected exactly one packaged app under {root}, found {len(apps)}")
    return apps[0]


def verify_app(app: Path, version: str, include_cua: bool = False) -> dict | None:
    info = app / "Contents/Info.plist"
    if not info.is_file():
        raise RuntimeError(f"missing {info}")
    if plist_value(info, "CFBundleIdentifier") != BUNDLE_ID:
        raise RuntimeError("unexpected bundle identifier")
    if plist_value(info, "CFBundleShortVersionString") != version:
        raise RuntimeError("CFBundleShortVersionString mismatch")
    executable_name = plist_value(info, "CFBundleExecutable")
    executable = app / "Contents/MacOS" / executable_name
    if not executable.is_file() or executable_name != "DeepSeek Harness":
        raise RuntimeError(f"unexpected main executable: {executable}")
    lipo = subprocess.run(["/usr/bin/lipo", "-archs", str(executable)], text=True, capture_output=True)
    if lipo.returncode != 0 or lipo.stdout.strip() != "arm64":
        raise RuntimeError(f"main executable is not thin arm64; not arm64: {lipo.stdout.strip()} {lipo.stderr.strip()}")
    if os.path.lexists(app / "Contents/Resources/app-update.yml"):
        raise RuntimeError("unexpected app-update.yml in local artifact")
    signed = subprocess.run(["/usr/bin/codesign", "--verify", "--deep", "--strict", str(app)], text=True, capture_output=True)
    if signed.returncode != 0:
        raise RuntimeError(f"codesign verification failed: {signed.stderr.strip()}")
    details = subprocess.run(["/usr/bin/codesign", "-dv", "--verbose=2", str(app)], text=True, capture_output=True)
    details_text = details.stdout + details.stderr
    if details.returncode != 0 or "Signature=adhoc" not in details_text.splitlines():
        raise RuntimeError(f"codesign is not the expected ad-hoc signature: {details_text.strip()}")
    return verify_cua_helper(app, include_cua)


def read_cua_generation(current: Path) -> str:
    if not current.is_file() or current.resolve(strict=True) != current:
        raise RuntimeError(f"missing or linked CUA helper receipt: {current}")
    try:
        selection = json.loads(current.read_text())
    except (OSError, ValueError) as exc:
        raise RuntimeError(f"cannot read CUA helper receipt: {current}") from exc
    generation = selection.get("bundle") if isinstance(selection, dict) else None
    if not isinstance(generation, str) or not re.fullmatch(r"[a-f0-9]{64}", generation) or selection != {"bundle": generation}:
        raise RuntimeError(f"invalid CUA helper generation receipt: {current}")
    return generation


def verify_cua_helper(app: Path, include_cua: bool) -> dict | None:
    helpers = [Path(directory) / CUA_APP_NAME
               for directory, dirs, files in os.walk(app, onerror=propagate_walk_error)
               if CUA_APP_NAME in dirs or CUA_APP_NAME in files]
    if not include_cua:
        if helpers:
            raise RuntimeError("unexpected DSH Computer Use.app without --include-cua")
        return None
    if len(helpers) != 1 or helpers[0].parent.parent != app / CUA_HELPER_ROOT:
        raise RuntimeError("expected exactly one DSH Computer Use.app in the packaged darwin-arm64 helper generation")
    helper = helpers[0]
    generation = read_cua_generation(app / CUA_HELPER_ROOT / "current.json")
    if generation != helper.parent.name:
        raise RuntimeError("CUA helper receipt does not select its packaged generation")
    info = helper / "Contents/Info.plist"
    executable = helper / "Contents/MacOS/dsh-cua-native"
    companion = helper / "Contents/Helpers/dsh-app-cast-helper"
    if (not helper.is_dir() or helper.resolve(strict=True) != helper
            or any(not p.is_file() or p.resolve(strict=True) != p for p in (info, executable, companion))
            or any(not os.access(p, os.X_OK) for p in (executable, companion))):
        raise RuntimeError("CUA helper bundle, plist and executable must be real packaged files")
    if plist_value(info, "CFBundleIdentifier") != CUA_BUNDLE_ID or plist_value(info, "CFBundleExecutable") != executable.name:
        raise RuntimeError("unexpected CUA helper bundle identifier or executable")
    for binary in (executable, companion):
        with binary.open("rb") as stream:
            thin_macho = stream.read(4) == b"\xcf\xfa\xed\xfe"
        arch = subprocess.run(["/usr/bin/lipo", "-archs", str(binary)], text=True, capture_output=True)
        if not thin_macho or arch.returncode != 0 or arch.stdout.strip() != "arm64":
            raise RuntimeError(f"CUA helper executable is not thin arm64: {binary.name}")
    for path in (helper, executable, companion):
        signed = subprocess.run(["/usr/bin/codesign", "--verify", "--strict", str(path)], text=True, capture_output=True)
        if signed.returncode != 0:
            raise RuntimeError(f"CUA helper codesign verification failed: {signed.stderr.strip()}")
        details = subprocess.run(["/usr/bin/codesign", "-dv", "--verbose=2", str(path)], text=True, capture_output=True)
        signatures = [line for line in (details.stdout + details.stderr).splitlines() if line.startswith("Signature=")]
        if details.returncode != 0 or signatures != ["Signature=adhoc"]:
            raise RuntimeError(f"CUA helper is not ad-hoc signed: {path.name}")
    return {"bundleId": CUA_BUNDLE_ID, "executableSha256": sha256_file(executable), "arch": "arm64", "generation": generation}


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def archive_zip(app: Path, output: Path) -> tuple[str, int]:
    if os.path.lexists(output):
        raise RuntimeError(f"output appeared during build; refusing to clobber: {output}")
    temporary = output.parent / f".{output.name}.partial-{os.getpid()}-{os.urandom(4).hex()}"
    try:
        subprocess.run(["/usr/bin/ditto", "-c", "-k", "--sequesterRsrc", "--keepParent", str(app), str(temporary)], check=True)
        if not temporary.is_file():
            raise RuntimeError("ditto did not create ZIP")
        import zipfile
        with zipfile.ZipFile(temporary) as archive:
            bad = archive.testzip()
            if bad is not None:
                raise RuntimeError(f"ZIP CRC failure at {bad}")
            prefix = f"{app.name}/Contents/"
            if archive.read(prefix + "Info.plist") != (app / "Contents/Info.plist").read_bytes():
                raise RuntimeError("archived bundle metadata differs from verified App")
            if not archive.getinfo(prefix + "MacOS/DeepSeek Harness").file_size:
                raise RuntimeError("empty executable in ZIP")
        os.link(temporary, output)
    finally:
        if temporary.exists():
            temporary.unlink()
    return sha256_file(output), output.stat().st_size


def run_build(args: argparse.Namespace, top: Path, preflight: dict) -> int:
    output = Path(preflight["output"])
    provenance_path = Path(args.provenance).expanduser() if args.provenance else Path(f"{output}.provenance.json")
    if os.path.lexists(provenance_path):
        raise RuntimeError(f"provenance already exists; refusing to clobber: {provenance_path}")
    scratch_root = Path(preflight["scratchRoot"])
    run_root = Path(tempfile.mkdtemp(prefix=RUN_PREFIX, dir=str(scratch_root)))
    os.chmod(run_root, 0o700)
    logs = run_root / "logs"
    logs.mkdir(mode=0o700)
    cache_root = Path(args.cache_root).expanduser()
    assert_private_target(cache_root, "--cache-root")
    validate_private_dir(cache_root, "--cache-root", must_exist=True)
    builder_cache = inspect_electron_builder_cache(cache_root)
    if builder_cache != preflight["electronBuilderCache"]:
        raise PreflightError("electron-builder cache changed since preflight")
    tools = preflight["tools"]
    node_path, node_prefix = stage_node(Path(tools["nodePath"]), Path(tools["headers"]), run_root)
    node, pnpm = str(node_path), tools["pnpmPath"]
    version = preflight["version"]
    include_cua, proxy = preflight["includeCua"], preflight["loopbackProxy"]
    swift = preflight.get("swiftToolchain")
    env = private_env(run_root, cache_root, str(node_prefix) if node_prefix else tools["nodeDir"],
                      str(node_path.parent), proxy=proxy, swift_toolchain=swift)
    try:
        if swift and probe_swift(swift, env) != swift["version"]:
            raise PreflightError("Swift version changed since preflight")
        verify_pnpm_runtime(preflight, env, node)
    except PreflightError as exc:
        print(f"local-candidate: preflight NO-GO: {exc}", file=sys.stderr)
        return EXIT_PREFLIGHT
    baseline_free = shutil.disk_usage(scratch_root).free
    lock_path = private_worktree_git_dir(top) / "local-candidate.lock"
    lock_fd = None
    try:
        lock_fd = os.open(lock_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        os.write(lock_fd, f"{os.getpid()}\n".encode())
    except FileExistsError:
        raise PreflightError(f"worktree is already occupied by another candidate run: {lock_path}") from None

    watched = [top, cache_root, scratch_root]
    if output.parent.exists():
        watched.append(output.parent)

    def guard() -> None:
        seen = set()
        for path in watched:
            st = os.stat(path)
            if st.st_dev in seen:
                continue
            seen.add(st.st_dev)
            free = shutil.disk_usage(path).free
            if free < SURGE_FLOOR_GIB * GIB:
                raise RuntimeError(
                    f"surge stop: {path} free {free / GIB:.2f} GiB below {SURGE_FLOOR_GIB} GiB reserve"
                )

    try:
        print(f"local-candidate: building {version} from {preflight['commit']}")
        if include_cua:
            native_root = cua_native_source(top)
            native_output = native_root / "bin/darwin-arm64"
            run_checked([
                "/usr/bin/xcrun", "python3", str(native_root / "build_app.py"),
                "--arch", "arm64", "--variant", "release", "--identity", "-",
                "--scratch-path", str(run_root / "cua-swift"),
                "--output-directory", str(native_output),
            ], top, env, logs / "cua-build.log", guard)
            prepared_generation = read_cua_generation(native_output / "current.json")
        run_checked([
            node, pnpm, "--dir", "apps/desktop", "run", "package:mac:arm64:unsigned",
            "--", "--dir", "--build-version", version,
        ], top, env, logs / "package.log", guard)
        app = find_app(top, node)
        cua_helper = verify_app(app, version, include_cua)
        if include_cua and (cua_helper is None or cua_helper.get("generation") != prepared_generation):
            raise RuntimeError("packaged CUA helper generation does not match this run's prepared receipt")
        with (logs / "package.log").open(errors="replace") as log:
            records = [line.split(" ", 1)[1].strip() for line in log if line.startswith("DESKTOP_PACKAGING_RECORD ")]
        if len(records) != 1:
            raise RuntimeError("packaging must print exactly one DESKTOP_PACKAGING_RECORD")
        record = records[0]
        root = top / "apps/desktop/.desktop-build/packaging-runs"
        if Path(record).parent != root or Path(record).resolve() != Path(record):
            raise RuntimeError(f"packaging record is not from this worktree: {record}")
        rr = packaging_record(record)
        expected = {
            "commit": preflight["commit"],
            "dirty": False,
            "node": preflight["tools"].get("node") or preflight["tools"]["node"],
            "version": version,
            "target": TARGET,
            "unsigned": True,
            "directory": True,
            "prepareOnly": False,
        }
        mismatches = {k: (rr.get(k), v) for k, v in expected.items() if rr.get(k) != v}
        if mismatches:
            raise RuntimeError(f"packaging run record mismatch: {mismatches}")
        receipt = verify_packaging_receipt(record, top)
        intermediate = run_root / f"{output.stem}.zip"
        digest, size = archive_zip(app, intermediate)
        expected_app = top / "apps/desktop/.desktop-build/targets/mac-arm64/unsigned-artifacts/mac-arm64/DeepSeek Harness.app"
        if app != expected_app or expected_app.resolve(strict=True) != expected_app:
            raise RuntimeError(f"refusing to delete unexpected app path: {app}")
        shutil.rmtree(app)
        output.parent.mkdir(parents=True, mode=0o700, exist_ok=False)
        final_free = shutil.disk_usage(output.parent).free
        if final_free < size + SYSTEM_RESERVE_GIB * GIB:
            raise RuntimeError(
                f"final output volume NO-GO: free {final_free / GIB:.2f} GiB < ZIP {size / GIB:.2f} GiB + reserve"
            )
        if os.path.lexists(output):
            raise RuntimeError(f"output appeared before final copy; refusing to clobber: {output}")
        partial = output.parent / f".{output.name}.partial-{os.getpid()}-{os.urandom(4).hex()}"
        shutil.copyfile(intermediate, partial)
        copied_digest = sha256_file(partial)
        if copied_digest != digest:
            partial.unlink()
            raise RuntimeError("copied ZIP SHA-256 mismatch")
        provenance = {
            "schema": "desktop-local-candidate/v1",
            "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "ok": True,
            "source": {
                "worktree": str(top),
                "commit": preflight["commit"],
                "version": version,
                "productVersion": preflight["productVersion"],
                "lockSha256": preflight["lockSha256"],
            },
            "toolchain": {
                "nodeRequested": preflight["tools"].get("node", preflight["tools"]["nodePath"]),
                "nodeRequestedVersion": preflight["tools"].get("node", preflight["tools"]["nodePath"]),
                "nodeActualInPackagingRun": rr.get("node"),
                "pnpm": preflight["tools"]["pnpm"],
                "headers": preflight["tools"].get("headers"),
                "electronCache": preflight.get("electronCache"),
                "electronBuilderCache": builder_cache,
                "nodeRequestedPath": tools["nodePath"],
                "nodePathUsed": node,
                "nodeStagedPrefix": str(node_prefix) if node_prefix else None,
                "loopbackProxy": proxy,
                **({"swiftToolchain": swift} if swift else {}),
            },
            "packaging": {
                "includeCua": include_cua,
                **({"cuaPreparedGeneration": prepared_generation} if include_cua else {}),
                "entry": "pnpm --dir apps/desktop run package:mac:arm64:unsigned -- --dir --build-version <version>",
                "builtInPackagedHostSmoke": True,
                "smokeReceipt": receipt,
                "testRange": "package-target built-in packaged-headless smoke; no additional smoke or GUI launch",
                "noGui": True,
                "scratchRoot": str(scratch_root),
                "surgeStopFloorGiB": SURGE_FLOOR_GIB,
                "scratchFreeAtStartGiB": round(baseline_free / GIB, 2),
                "intermediateZip": str(intermediate),
            },
            "capacityPolicy": {
                "minimumFreeGiB": MIN_FREE_GIB,
                "systemReserveGiB": SYSTEM_RESERVE_GIB,
                "knownPhaseGiB": KNOWN_PHASE_GIB,
                "unprovenHeadroomGiB": round(MIN_FREE_GIB - SYSTEM_RESERVE_GIB - KNOWN_PHASE_GIB, 2),
            },
            "artifact": {
                "path": str(output),
                "bytes": size,
                "sha256": digest,
                "sha256Sidecar": f"{output}.sha256",
                "zipTest": "zipfile.ZipFile.testzip passed for every entry",
                "bundleId": BUNDLE_ID,
                "arch": "arm64",
                "appUpdateSource": False,
                "cuaHelper": cua_helper,
            },
            "runRoot": str(run_root),
        }
        sidecar = Path(f"{output}.sha256")
        if os.path.lexists(sidecar):
            raise RuntimeError(f"sha256 sidecar already exists; refusing to clobber: {sidecar}")
        with sidecar.open("x", encoding="utf-8") as stream:
            stream.write(f"{digest}  {output.name}\n")
        if os.path.lexists(provenance_path):
            raise RuntimeError(f"provenance appeared before publish: {provenance_path}")
        with provenance_path.open("x", encoding="utf-8") as stream:
            stream.write(json.dumps(provenance, ensure_ascii=False, indent=2) + "\n")
        # ZIP is published last, after sidecar and provenance are complete.
        os.link(partial, output)
        partial.unlink()
        if lock_fd is not None:
            os.close(lock_fd)
            lock_fd = None
            lock_path.unlink(missing_ok=True)
        print(f"local-candidate: OK {output} sha256={digest}")
        print(f"local-candidate: provenance {provenance_path}")
        return EXIT_OK
    except KeyboardInterrupt:
        print("local-candidate: interrupted; partial run retained", file=sys.stderr)
        return EXIT_INTERRUPT
    except Exception as exc:
        print(f"local-candidate: build failed: {exc}; partial run {run_root}", file=sys.stderr)
        return EXIT_BUILD
    finally:
        if lock_fd is not None:
            os.close(lock_fd)
            lock_path.unlink(missing_ok=True)


def packaging_record(run_dir: str) -> dict:
    path = Path(run_dir) / "run.json"
    try:
        value = json.loads(path.read_text())
    except (OSError, json.JSONDecodeError) as exc:
        raise RuntimeError(f"cannot read packaging run record {path}: {exc}") from exc
    if not isinstance(value, dict):
        raise RuntimeError(f"packaging run record is not an object: {path}")
    return value


def private_worktree_git_dir(worktree: Path) -> Path:
    git_dir = Path(run_git(worktree, "rev-parse", "--absolute-git-dir")).resolve()
    common = Path(run_git(worktree, "rev-parse", "--path-format=absolute", "--git-common-dir")).resolve()
    if git_dir == common:
        raise PreflightError("refuse to lock a main Git checkout; use a linked worktree")
    if not git_dir.is_dir() or git_dir == worktree:
        raise PreflightError(f"cannot resolve a worktree-private Git directory: {git_dir}")
    return git_dir


def verify_packaging_receipt(run_dir: str, worktree: Path) -> dict:
    record = packaging_record(run_dir)
    runs_root = worktree / "apps/desktop/.desktop-build/packaging-runs"
    if Path(run_dir).parent.resolve() != runs_root.resolve():
        raise RuntimeError(f"packaging run is not a direct child of {runs_root}")
    if len(list(runs_root.iterdir())) != 1:
        raise RuntimeError(f"packaging runs directory is not unique: {runs_root}")
    result_path = Path(run_dir) / "result.json"
    try:
        result = json.loads(result_path.read_text())
    except (OSError, json.JSONDecodeError) as exc:
        raise RuntimeError(f"missing/invalid packaging result: {result_path}: {exc}") from exc
    if result.get("success") is not True:
        raise RuntimeError(f"packaging result not successful: {result_path}")
    stage = "exec tsx scripts/smoke-packaged-runtime.ts --unsigned"
    found = False
    events_path = Path(run_dir) / "events.jsonl"
    with events_path.open(errors="ignore") as stream:
        for line in stream:
            try:
                event = json.loads(line)
            except json.JSONDecodeError:
                continue
            if event.get("type") != "stage-end" or event.get("stage") != stage:
                continue
            flags = ("timedOut", "fatalObserved", "launchError", "outputError", "terminationError")
            if event.get("code") == 0 and event.get("signal") is None and all(
                flag in event and event[flag] is False for flag in flags
            ):
                found = True
    if not found:
        raise RuntimeError(f"packaged-host smoke receipt missing/unsuccessful in {events_path}")
    return {"run": run_dir, "smokeStage": stage, "result": result}


def verify_pnpm_runtime(preflight: dict, env: dict, node: str | None = None) -> None:
    node = node if node is not None else preflight["tools"]["nodePath"]
    pnpm = preflight["tools"]["pnpmPath"]
    pin = preflight["tools"].get("pnpmPin")
    result = subprocess.run([node, pnpm, "--version"], text=True, capture_output=True, env=env)
    actual = result.stdout.strip()
    if result.returncode != 0 or not actual:
        raise PreflightError(f"pnpm --version failed: {result.stderr.strip()}")
    if pin and actual != pin:
        raise PreflightError(f"pnpm actual {actual} does not equal candidate pin {pin}")
    if not actual.startswith("11."):
        raise PreflightError(f"pnpm 11 required, actual {actual}")


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Check or build a local macOS arm64 Desktop candidate without installing or publishing.",
    )
    parser.add_argument("command", choices=("check", "build"))
    parser.add_argument("--worktree", required=True, help="absolute DSH source worktree")
    parser.add_argument("--commit", required=True, help="full 40-character Git SHA")
    parser.add_argument("--version", required=True, help="candidate local build version")
    parser.add_argument("--output", help="new .zip path (required for build)")
    parser.add_argument("--provenance", help="provenance JSON path (default OUT.provenance.json)")
    parser.add_argument("--node", help="absolute Node 24.22.3+ executable on the 24.x release line")
    parser.add_argument("--pnpm", help="absolute pnpm entry")
    parser.add_argument("--headers", help="absolute Node headers include/node directory")
    parser.add_argument("--cache-root", help="private prepared packaging cache directory")
    parser.add_argument("--swift-toolchain", help="absolute path to a trusted private .xctoolchain for xcrun")
    parser.add_argument("--include-cua", action="store_true", help="build and require the signed arm64 Computer Use helper")
    parser.add_argument("--proxy", help="explicit HTTP loopback proxy (http://127.0.0.1:PORT or http://localhost:PORT)")
    parser.add_argument("--scratch-root", help="private exclusive work-disk directory for build intermediates")
    parser.add_argument("--min-free-gib", type=float, default=MIN_FREE_GIB,
                        help=f"conservative free-space floor; cannot be below {MIN_FREE_GIB_FLOOR} GiB")
    return parser.parse_args(argv)


def main(argv: list[str]) -> int:
    args = parse_args(argv)
    if sys.platform != "darwin" or platform.machine() != "arm64":
        error("macOS Apple Silicon is required")
        return EXIT_PREFLIGHT
    try:
        top, preflight = check_exclusive(args, args.command == "build")
        if args.command == "check":
            print("local-candidate: check OK")
            print(json.dumps(preflight, ensure_ascii=False, indent=2))
            return EXIT_OK
        return run_build(args, top, preflight)
    except (PreflightError, OSError, json.JSONDecodeError, KeyError, ValueError) as exc:
        error(f"preflight NO-GO: {exc}")
        return EXIT_PREFLIGHT
    except KeyboardInterrupt:
        error("interrupted")
        return EXIT_INTERRUPT


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
