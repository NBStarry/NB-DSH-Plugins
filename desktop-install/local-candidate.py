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


def validate_toolchain(args: argparse.Namespace, worktree: Path) -> dict:
    node = resolved_dir(args.node, "--node") if args.node else shutil.which("node")
    if not node:
        raise PreflightError("--node is required (or a Node 24 executable on PATH)")
    node_path = Path(node)
    node_raw, node_ver = tool_version(node_path, "node")
    if node_ver[0] != 24 or node_ver < (24, 9, 0):
        raise PreflightError(f"Node 24.9+ required, found {node_raw}")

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
    for required in ("node.h", "config.gypi"):
        if not (headers / required).is_file():
            raise PreflightError(f"headers missing {headers / required}")
    header_version = f"{node_ver[0]}.{node_ver[1]}.{node_ver[2]}"
    node_version_h = headers / "node_version.h"
    if not node_version_h.is_file():
        raise PreflightError(f"headers node_version.h is required: {node_version_h}")
    text = node_version_h.read_text(errors="ignore")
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


def check_exclusive(args: argparse.Namespace, build: bool) -> tuple[Path, dict]:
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
    elif build:
        raise PreflightError("--scratch-root is required for build; final --output may be an ignored local-packages directory")

    if args.cache_root:
        cache_root = resolved_dir(args.cache_root, "--cache-root")
    else:
        cache_root = None
    if build and cache_root is None:
        raise PreflightError("--cache-root is required for build")
    if cache_root is not None:
        validate_private_dir(cache_root, "--cache-root", must_exist=True)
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
    return top, {
        "worktree": str(top),
        "commit": args.commit,
        "version": version,
        "productVersion": product.get("version"),
        "lockSha256": hashlib.sha256((top / "pnpm-lock.yaml").read_bytes()).hexdigest(),
        "tools": tools,
        "electronCache": {"path": str(electron_cache), "sha256": electron_sha} if cache_root else None,
        "output": str(output) if output else None,
        "scratchRoot": str(scratch_root) if scratch_root else None,
        "capacity": capacity,
    }


def private_env(run_root: Path, cache_root: Path, node_dir: str, node_bin: str) -> dict:
    home = run_root / "home"
    tmp = run_root / "tmp"
    for directory in (home, tmp):
        directory.mkdir(mode=0o700, exist_ok=True)
    env = {
        "PATH": f"{node_bin}:/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin",
        "HOME": str(home),
        "TMPDIR": str(tmp),
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
        "USER": os.environ.get("USER", "builder"),
        "LOGNAME": os.environ.get("LOGNAME", os.environ.get("USER", "builder")),
        "SHELL": "/bin/sh",
        "CI": "1",
        "DSH_DESKTOP_PACKAGE_CACHE_DIR": str(cache_root),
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
    return env


def run_checked(command: list[str], cwd: Path, env: dict, log: Path, guard=None) -> None:
    with log.open("ab") as stream:
        process = subprocess.Popen(
            command, cwd=cwd, env=env, stdout=stream, stderr=subprocess.STDOUT,
            start_new_session=True,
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
    value = data.get(key)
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


def verify_app(app: Path, version: str) -> None:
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
    run_root = Path(tempfile.mkdtemp(prefix=f".{output.stem}.run-", dir=str(scratch_root)))
    os.chmod(run_root, 0o700)
    logs = run_root / "logs"
    logs.mkdir(mode=0o700)
    cache_root = Path(args.cache_root).expanduser().resolve()
    node = preflight["tools"]["nodePath"]
    pnpm = preflight["tools"]["pnpmPath"]
    version = preflight["version"]
    env = private_env(run_root, cache_root, preflight["tools"]["nodeDir"], str(Path(node).parent))
    try:
        verify_pnpm_runtime(preflight, env)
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
        run_checked([
            node, pnpm, "--dir", "apps/desktop", "run", "package:mac:arm64:unsigned",
            "--", "--dir", "--build-version", version,
        ], top, env, logs / "package.log", guard)
        app = find_app(top, node)
        verify_app(app, version)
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
            },
            "packaging": {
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


def verify_pnpm_runtime(preflight: dict, env: dict) -> None:
    node = preflight["tools"]["nodePath"]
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
    parser.add_argument("--node", help="absolute Node 24 executable")
    parser.add_argument("--pnpm", help="absolute pnpm entry")
    parser.add_argument("--headers", help="absolute Node headers include/node directory")
    parser.add_argument("--cache-root", help="private prepared packaging cache directory")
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
