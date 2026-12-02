#!/usr/bin/env python3
"""Contract tests for desktop-install/local-candidate.py.

These tests are deliberately black-box: they invoke the real CLI in a private
temporary HOME/TMP and never invoke a real package build, installer, network,
profile, or the shared desktop build directory. They cover preflight refusal
paths and the "check must not start a build" property.

A minimal synthetic positive check uses a non-product fixture and exercises only
the read-only check path. No real package build is run. No production code gets
a test or bypass hook.
"""
from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import plistlib
import shutil
import subprocess
import sys
import tempfile
import types
import unittest
import zipfile
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
DESKTOP_INSTALL = HERE.parent
CLI = DESKTOP_INSTALL / "local-candidate.py"
PYTHON = sys.executable


def _write_executable(path: Path, body: str) -> None:
    path.write_text(body, encoding="utf-8")
    path.chmod(0o755)


class CandidateFixture:
    def __init__(self, root: Path) -> None:
        self.root = root
        self.worktree = root / "candidate"
        self.home = root / "home"
        self.tmp = root / "tmp"
        self.headers = root / "headers"
        self.out = root / "out"
        self.out.mkdir(parents=True)
        self.home.mkdir(mode=0o700)
        self.tmp.mkdir(mode=0o700)
        self.headers.mkdir()
        self.main = root / "main"
        self.main.mkdir()
        (self.main / "apps" / "desktop").mkdir(parents=True)
        (self.main / "apps" / "desktop" / "package.json").write_text(
            json.dumps(
                {
                    "name": "@deepseek-ai/dsh-desktop",
                    "version": "0.2.2-alpha.2",
                    "packageManager": "pnpm@11.28.5",
                }
            ) + "\n",
            encoding="utf-8",
        )
        (self.main / "pnpm-lock.yaml").write_text("lockfileVersion: '9.0'\n", encoding="utf-8")
        (self.main / ".gitignore").write_text("node_modules/\n.desktop-build/\n", encoding="utf-8")
        (self.main / "package.json").write_text(json.dumps({"packageManager": "pnpm@11.28.5"}) + "\n", encoding="utf-8")
        (self.main / "scripts" / "primary-runtime").mkdir(parents=True)
        (self.main / "scripts" / "primary-runtime" / "lock.json").write_text(
            json.dumps(
                {
                    "targets": {
                        "mac-arm64": {
                            "nodeSha256": "1" * 64,
                            "pythonSha256": "2" * 64,
                            "wheels": [{"sha256": "3" * 64}],
                        }
                    },
                    "wheels": [{"sha256": "4" * 64}],
                }
            ) + "\n",
            encoding="utf-8",
        )
        self.git_main("init", "-q")
        self.git_main("config", "user.name", "candidate-test")
        self.git_main("config", "user.email", "candidate-test@example.invalid")
        self.git_main("add", ".")
        self.git_main("commit", "-q", "-m", "fixture")
        self.commit = self.git_main("rev-parse", "HEAD").strip()
        self.git_main("worktree", "add", "--detach", str(self.worktree), self.commit)
        self.node = root / "fake-node"
        self.pnpm = root / "fake-pnpm"
        self.marker = root / "build-invoked"
        _write_executable(
            self.node,
            "#!/bin/sh\n"
            "if [ \"$1\" = --version ]; then echo v24.9.0; exit 0; fi\n"
            "exec /opt/homebrew/bin/node \"$@\"\n",
        )
        _write_executable(
            self.pnpm,
            "#!/usr/bin/env node\n"
            "const fs = require('node:fs');\n"
            f"fs.writeFileSync({str(self.marker)!r}, 'invoked');\n"
            "console.log('11.28.5');\n",
        )

    def git_main(self, *args: str) -> str:
        return subprocess.run(
            ["git", "-C", str(self.main), *args],
            check=True,
            capture_output=True,
            text=True,
        ).stdout

    def git(self, *args: str) -> str:
        return subprocess.run(
            ["git", "-C", str(self.worktree), *args],
            check=True,
            capture_output=True,
            text=True,
        ).stdout

    def make_ready(self) -> None:
        """Create the non-product input shape needed for a successful check only."""
        (self.worktree / "node_modules").mkdir()
        desktop_modules = self.worktree / "apps" / "desktop" / "node_modules"
        desktop_modules.mkdir()
        electron = desktop_modules / "electron"
        electron.mkdir()
        (electron / "package.json").write_text(json.dumps({"version": "1.2.3"}) + "\n", encoding="utf-8")
        self.ready_headers = self.root / "headers" / "24.9.0" / "include" / "node"
        self.ready_headers.mkdir(parents=True)
        (self.ready_headers / "node.h").write_text("/* fixture */\n", encoding="utf-8")
        (self.ready_headers / "config.gypi").write_text("{}\n", encoding="utf-8")
        (self.ready_headers / "node_version.h").write_text(
            "#define NODE_MAJOR_VERSION 24\n#define NODE_MINOR_VERSION 9\n#define NODE_PATCH_VERSION 0\n",
            encoding="utf-8",
        )
        self.cache = self.root / "cache"
        self.cache.mkdir(mode=0o700)
        (self.cache / "pnpm-store").mkdir()
        (self.cache / "pnpm-store" / ".keep").write_text("fixture\n", encoding="utf-8")
        import urllib.parse
        archive_name = "electron-v1.2.3-darwin-arm64.zip"
        url_dir = "https://github.com/electron/electron/releases/download/v1.2.3"
        downloads = self.cache / "downloads" / hashlib.sha256(url_dir.encode()).hexdigest()
        downloads.mkdir(parents=True)
        self.electron_archive = downloads / archive_name
        self.electron_archive.write_bytes(b"electron fixture")
        digest = hashlib.sha256(self.electron_archive.read_bytes()).hexdigest()
        (electron / "checksums.json").write_text(json.dumps({archive_name: digest}) + "\n", encoding="utf-8")
        for name in ("1" * 64, "2" * 64, "3" * 64, "4" * 64):
            (self.cache / "downloads" / name).write_bytes(b"primary fixture")

    def args(self, build: bool = False) -> types.SimpleNamespace:
        return types.SimpleNamespace(
            worktree=self.worktree,
            commit=self.commit,
            version="0.2.2-alpha.2.local.1.0",
            output=None,
            cache_root=self.cache,
            scratch_root=None,
            home=self.home,
            tmp=self.tmp,
            min_free_gib=20,
            node=self.node,
            pnpm=self.pnpm,
            headers=self.ready_headers,
        )

    def env(self) -> dict[str, str]:
        return {
            "PATH": os.environ.get("PATH", "/usr/bin:/bin:/usr/sbin:/sbin"),
            "HOME": str(self.home),
            "TMPDIR": str(self.tmp),
            "PYTHONDONTWRITEBYTECODE": "1",
            "LANG": "C",
            "LC_ALL": "C",
        }

    def run(self, mode: str, *extra: str, worktree: Path | None = None, timeout: int = 20) -> subprocess.CompletedProcess[str]:
        args = [
            PYTHON,
            str(CLI),
            mode,
            "--worktree", str(worktree or self.worktree),
            "--commit", self.commit,
            "--version", "0.2.2-alpha.2.local.1.0",
            "--node", str(self.node),
            "--pnpm", str(self.pnpm),
            "--headers", str(self.headers),
            *extra,
        ]
        return subprocess.run(args, capture_output=True, text=True, env=self.env(), timeout=timeout)

    def tree_hashes(self) -> dict[str, str]:
        result: dict[str, str] = {}
        for path in sorted(self.worktree.rglob("*")):
            rel = str(path.relative_to(self.worktree))
            if path.is_file():
                result[rel] = hashlib.sha256(path.read_bytes()).hexdigest()
        return result


class LocalCandidateContractTest(unittest.TestCase):
    def setUp(self) -> None:
        self.root = Path(tempfile.mkdtemp(prefix="local-candidate-test-")).resolve()
        self.fx = CandidateFixture(self.root)

    def tearDown(self) -> None:
        shutil.rmtree(self.root, ignore_errors=True)

    def assert_no_go(self, proc: subprocess.CompletedProcess[str]) -> None:
        self.assertEqual(proc.returncode, 2, f"expected preflight NO-GO (2), got {proc.returncode}\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}")

    def test_help_mentions_check_and_build(self) -> None:
        proc = subprocess.run(
            [PYTHON, str(CLI), "--help"],
            capture_output=True,
            text=True,
            env=self.fx.env(),
            timeout=20,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        text = proc.stdout + proc.stderr
        self.assertIn("check", text)
        self.assertIn("build", text)
        self.assertIn("--worktree", text)
        self.assertIn("--commit", text)

    def test_missing_worktree_is_preflight_no_go(self) -> None:
        proc = self.fx.run("check", worktree=self.fx.root / "missing")
        self.assert_no_go(proc)

    def test_missing_toolchain_is_preflight_no_go(self) -> None:
        self.fx.make_ready()
        args = self.fx.args()
        args.node = str(self.fx.root / "missing-node")
        args.pnpm = str(self.fx.root / "missing-pnpm")
        self._check_error(args, "does not exist|not an executable")

    def _module(self):
        spec = importlib.util.spec_from_file_location("local_candidate_under_test", CLI)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def _check_error(self, args, pattern: str, build: bool = False) -> None:
        module = self._module()
        with mock.patch.object(
            module.shutil,
            "disk_usage",
            return_value=types.SimpleNamespace(total=0, used=0, free=25 * 1024 ** 3),
        ):
            with self.assertRaisesRegex(module.PreflightError, pattern):
                module.check_exclusive(args, build=build)

    def _fake_app(self, at_expected: bool = False) -> Path:
        if at_expected:
            app = self.fx.worktree / "apps/desktop/.desktop-build/targets/mac-arm64/unsigned-artifacts/mac-arm64/DeepSeek Harness.app"
        else:
            app = self.fx.root / "fixture-app" / "DeepSeek Harness.app"
        (app / "Contents" / "MacOS").mkdir(parents=True)
        (app / "Contents" / "Info.plist").write_bytes(
            plistlib.dumps(
                {
                    "CFBundleIdentifier": "com.deepseek.harness",
                    "CFBundleShortVersionString": "0.2.2-alpha.2.local.1.0",
                    "CFBundleExecutable": "DeepSeek Harness",
                }
            )
        )
        (app / "Contents" / "MacOS" / "DeepSeek Harness").write_text("fixture", encoding="utf-8")
        return app

    def _lipo_arm64(self, app: Path):
        return subprocess.CompletedProcess(["/usr/bin/lipo"], 0, "arm64\n", "")

    def _codesign(self, app: Path, rc: int, err: str = ""):
        return subprocess.CompletedProcess(["/usr/bin/codesign"], rc, "", err)

    def test_codesign_failure_is_rejected(self) -> None:
        module = self._module()
        app = self._fake_app()
        with mock.patch.object(module.subprocess, "run", side_effect=[self._lipo_arm64(app), self._codesign(app, 1, "bad signature")]):
            with self.assertRaisesRegex(RuntimeError, "codesign verification failed"):
                module.verify_app(app, "0.2.2-alpha.2.local.1.0")

    def test_app_update_source_is_rejected(self) -> None:
        module = self._module()
        app = self._fake_app()
        (app / "Contents" / "Resources").mkdir()
        (app / "Contents" / "Resources" / "app-update.yml").write_text("feed: bad\n", encoding="utf-8")
        with mock.patch.object(module.subprocess, "run", side_effect=[self._lipo_arm64(app)]):
            with self.assertRaisesRegex(RuntimeError, "app-update.yml"):
                module.verify_app(app, "0.2.2-alpha.2.local.1.0")

    def test_dangling_app_update_symlink_is_rejected(self) -> None:
        module = self._module()
        app = self._fake_app()
        resources = app / "Contents" / "Resources"
        resources.mkdir()
        (resources / "app-update.yml").symlink_to(self.fx.root / "missing-update-source")
        with mock.patch.object(module.subprocess, "run", side_effect=[self._lipo_arm64(app)]):
            with self.assertRaisesRegex(RuntimeError, "app-update.yml"):
                module.verify_app(app, "0.2.2-alpha.2.local.1.0")

    def test_non_arm64_executable_is_rejected(self) -> None:
        module = self._module()
        app = self._fake_app()
        non_arm = subprocess.CompletedProcess(["/usr/bin/lipo"], 0, "x86_64\n", "")
        with mock.patch.object(module.subprocess, "run", side_effect=[non_arm]):
            with self.assertRaisesRegex(RuntimeError, "arm64"):
                module.verify_app(app, "0.2.2-alpha.2.local.1.0")

    def test_wrong_commit_is_preflight_no_go(self) -> None:
        proc = self.fx.run("check", "--commit", "0" * 40)
        self.assert_no_go(proc)

    def test_dirty_worktree_is_preflight_no_go(self) -> None:
        (self.fx.worktree / "untracked.txt").write_text("dirty\n", encoding="utf-8")
        proc = self.fx.run("check")
        self.assert_no_go(proc)

    def test_missing_headers_is_preflight_no_go(self) -> None:
        self.fx.make_ready()
        args = self.fx.args()
        args.headers = str(self.fx.root / "missing-headers")
        self._check_error(args, "headers.*does not exist|does not exist")

    def test_impossible_free_space_is_preflight_no_go(self) -> None:
        self.fx.make_ready()
        args = self.fx.args()
        args.min_free_gib = 999999
        module = self._module()
        with self.assertRaisesRegex(module.PreflightError, "capacity NO-GO"):
            module.check_exclusive(args, build=False)

    def test_existing_output_is_refused_and_unchanged(self) -> None:
        target = self.fx.out / "candidate.zip"
        target.write_bytes(b"old deliverable")
        before = hashlib.sha256(target.read_bytes()).hexdigest()
        proc = self.fx.run("check", "--output", str(target))
        self.assert_no_go(proc)
        self.assertEqual(hashlib.sha256(target.read_bytes()).hexdigest(), before)
        self.assertEqual(target.read_bytes(), b"old deliverable")

    def test_build_existing_output_is_refused_without_overwrite(self) -> None:
        target = self.fx.out / "candidate.zip"
        target.write_bytes(b"old deliverable")
        before = hashlib.sha256(target.read_bytes()).hexdigest()
        proc = self.fx.run("build", "--output", str(target))
        self.assertIn(proc.returncode, (2, 3), proc.stderr)
        self.assertEqual(target.read_bytes(), b"old deliverable")
        self.assertEqual(hashlib.sha256(target.read_bytes()).hexdigest(), before)
        self.assertFalse(self.fx.marker.exists(), "output conflict must be refused before a build")

    def test_invalid_local_version_is_preflight_no_go(self) -> None:
        proc = self.fx.run("check", "--version", "0.2.2-alpha.2")
        self.assert_no_go(proc)

    def test_check_is_read_only_and_never_invokes_build(self) -> None:
        before = self.fx.tree_hashes()
        proc = self.fx.run("check")
        self.assertIn(proc.returncode, (0, 2), proc.stderr)
        self.assertEqual(self.fx.tree_hashes(), before)
        self.assertFalse(self.fx.marker.exists(), "check must not invoke the build/pnpm toolchain")

    def test_build_preflight_failure_creates_no_output_or_build_marker(self) -> None:
        self.fx.make_ready()
        scratch = self.fx.root / "scratch"
        scratch.mkdir(mode=0o700)
        target = self.fx.root / "new-output" / "candidate.zip"
        proc = self.fx.run(
            "build", "--output", str(target),
            "--scratch-root", str(scratch),
            "--cache-root", str(self.fx.cache),
            "--headers", str(self.fx.root / "missing-headers"),
        )
        self.assert_no_go(proc)
        self.assertFalse(target.exists())
        self.assertFalse(self.fx.marker.exists(), "preflight failure must not start a build")

    def test_build_missing_scratch_root_is_preflight_no_go(self) -> None:
        self.fx.make_ready()
        target = self.fx.root / "new-output" / "new-candidate.zip"
        args = self.fx.args()
        args.output = str(target)
        args.scratch_root = None
        self._check_error(args, "scratch-root", build=True)
        self.assertFalse(target.exists())
        self.assertFalse(self.fx.marker.exists())

    def test_missing_electron_archive_blocks_check(self) -> None:
        self.fx.make_ready()
        self.fx.electron_archive.unlink()
        (self.fx.cache / "downloads" / "unrelated.bin").write_bytes(b"still nonempty")
        module = self._module()
        with mock.patch.object(
            module.shutil,
            "disk_usage",
            return_value=types.SimpleNamespace(total=0, used=0, free=25 * 1024 ** 3),
        ):
            with self.assertRaisesRegex(module.PreflightError, "Electron .* cache is missing"):
                module.check_exclusive(self.fx.args(), build=False)
        self.assertFalse(self.fx.marker.exists())

    def test_electron_cache_checksum_mismatch_blocks_check(self) -> None:
        self.fx.make_ready()
        (self.fx.worktree / "apps/desktop/node_modules/electron/checksums.json").write_text(
            json.dumps({"electron-v1.2.3-darwin-arm64.zip": "0" * 64}) + "\n", encoding="utf-8"
        )
        module = self._module()
        with mock.patch.object(
            module.shutil,
            "disk_usage",
            return_value=types.SimpleNamespace(total=0, used=0, free=25 * 1024 ** 3),
        ):
            with self.assertRaisesRegex(module.PreflightError, "Electron cache SHA-256 mismatch"):
                module.check_exclusive(self.fx.args(), build=False)
        self.assertFalse(self.fx.marker.exists())

    def test_empty_downloads_blocks_check(self) -> None:
        self.fx.make_ready()
        shutil.rmtree(self.fx.cache / "downloads")
        (self.fx.cache / "downloads").mkdir()
        module = self._module()
        with mock.patch.object(
            module.shutil,
            "disk_usage",
            return_value=types.SimpleNamespace(total=0, used=0, free=25 * 1024 ** 3),
        ):
            with self.assertRaisesRegex(module.PreflightError, "cache is not prepared"):
                module.check_exclusive(self.fx.args(), build=False)
        self.assertFalse(self.fx.marker.exists())

    def test_empty_pnpm_store_blocks_check(self) -> None:
        self.fx.make_ready()
        (self.fx.cache / "pnpm-store" / ".keep").unlink()
        module = self._module()
        with mock.patch.object(
            module.shutil,
            "disk_usage",
            return_value=types.SimpleNamespace(total=0, used=0, free=25 * 1024 ** 3),
        ):
            with self.assertRaisesRegex(module.PreflightError, "cache is not prepared"):
                module.check_exclusive(self.fx.args(), build=False)
        self.assertFalse(self.fx.marker.exists())

    def _run_checked_mock(self, create_app: bool = False):
        def fake(command, cwd, env, log, guard=None):
            run_dir = self.fx.worktree / "apps/desktop/.desktop-build/packaging-runs" / f"run-{os.getpid()}"
            run_dir.mkdir(parents=True)
            (run_dir / "run.json").write_text(
                json.dumps(
                    {
                        "commit": self.fx.commit,
                        "dirty": False,
                        "node": "v24.9.0",
                        "version": "0.2.2-alpha.2.local.1.0",
                        "target": "mac-arm64",
                        "unsigned": True,
                        "directory": True,
                        "prepareOnly": False,
                    }
                ) + "\n",
                encoding="utf-8",
            )
            if create_app:
                app = Path(cwd) / "apps/desktop/.desktop-build/targets/mac-arm64/unsigned-artifacts/mac-arm64/DeepSeek Harness.app"
                (app / "Contents" / "MacOS").mkdir(parents=True)
                (app / "Contents" / "Info.plist").write_bytes(
                    plistlib.dumps(
                        {
                            "CFBundleIdentifier": "com.deepseek.harness",
                            "CFBundleShortVersionString": "0.2.2-alpha.2.local.1.0",
                            "CFBundleExecutable": "DeepSeek Harness",
                        }
                    )
                )
                (app / "Contents" / "MacOS" / "DeepSeek Harness").write_text("fixture", encoding="utf-8")
            log.parent.mkdir(parents=True, exist_ok=True)
            log.write_text(f"DESKTOP_PACKAGING_RECORD {run_dir}\n", encoding="utf-8")
            (run_dir / "result.json").write_text(json.dumps({"success": True}) + "\n", encoding="utf-8")
            (run_dir / "events.jsonl").write_text(
                json.dumps(
                    {
                        "type": "stage-end",
                        "stage": "exec tsx scripts/smoke-packaged-runtime.ts --unsigned",
                        "code": 0,
                        "signal": None,
                        "timedOut": False,
                        "fatalObserved": False,
                        "launchError": False,
                        "outputError": False,
                        "terminationError": False,
                    }
                ) + "\n",
                encoding="utf-8",
            )
        return fake

    def _publish_args(self, output: Path) -> types.SimpleNamespace:
        return types.SimpleNamespace(
            worktree=self.fx.worktree,
            commit=self.fx.commit,
            version="0.2.2-alpha.2.local.1.0",
            output=str(output),
            provenance=str(output) + ".provenance.json",
            cache_root=self.fx.cache,
            home=self.fx.home,
            tmp=self.fx.tmp,
            scratch_root=self.fx.root / "scratch",
            node=self.fx.node,
            pnpm=self.fx.pnpm,
            headers=self.fx.ready_headers,
        )

    def _publish_preflight(self, output: Path) -> dict:
        scratch = self.fx.root / "scratch"
        scratch.mkdir(mode=0o700, exist_ok=True)
        return {
            "output": str(output),
            "scratchRoot": str(scratch),
            "commit": self.fx.commit,
            "version": "0.2.2-alpha.2.local.1.0",
            "productVersion": "0.2.2-alpha.2",
            "lockSha256": "fixture-lock",
            "tools": {
                "node": "v24.9.0",
                "nodePath": str(self.fx.node),
                "pnpmPath": str(self.fx.pnpm),
                "nodeDir": "/fixture/node/include",
                "pnpm": "11.28.5",
                "pnpmPin": "11.28.5",
            },
            "electronCache": {"path": str(self.fx.electron_archive), "sha256": "fixture"},
        }

    def _publish_app(self) -> Path:
        self.fx.make_ready()
        return self._fake_app(at_expected=True)

    def test_archive_publish_success_sidecar_provenance(self) -> None:
        module = self._module()
        app = self._publish_app()
        outdir = self.fx.root / "deliver"
        output = outdir / "DeepSeekHarness-0.2.2-alpha.2.local.1.0-fixture.zip"
        args = self._publish_args(output)
        preflight = self._publish_preflight(output)
        with mock.patch.object(module, "run_checked", self._run_checked_mock()), \
             mock.patch.object(module, "find_app", lambda worktree, node: app), \
             mock.patch.object(module, "verify_app", lambda app, version: None):
            rc = module.run_build(args, self.fx.worktree, preflight)
        self.assertEqual(rc, 0)
        self.assertTrue(output.is_file())
        digest = hashlib.sha256(output.read_bytes()).hexdigest()
        self.assertEqual((output.parent / (output.name + ".sha256")).read_text(encoding="utf-8"), f"{digest}  {output.name}\n")
        provenance = json.loads((output.parent / (output.name + ".provenance.json")).read_text(encoding="utf-8"))
        self.assertEqual(provenance["artifact"]["sha256"], digest)
        self.assertEqual(provenance["artifact"]["sha256Sidecar"], str(output) + ".sha256")
        self.assertEqual(provenance["source"]["commit"], self.fx.commit)
        self.assertEqual(provenance["artifact"]["path"], str(output))
        with zipfile.ZipFile(output) as archive:
            self.assertIsNone(archive.testzip())

    def _run_checked_record(self, write_run_json: bool = True, node: str = "v24.9.0", success: bool = True, bad_stage: bool = False, create_app: bool = False):
        def fake(command, cwd, env, log, guard=None):
            run_dir = self.fx.worktree / "apps/desktop/.desktop-build/packaging-runs" / f"run-{os.getpid()}-{write_run_json}"
            run_dir.mkdir(parents=True)
            if create_app:
                app = Path(cwd) / "apps/desktop/.desktop-build/targets/mac-arm64/unsigned-artifacts/mac-arm64/DeepSeek Harness.app"
                (app / "Contents" / "MacOS").mkdir(parents=True)
                (app / "Contents" / "Info.plist").write_bytes(
                    plistlib.dumps(
                        {
                            "CFBundleIdentifier": "com.deepseek.harness",
                            "CFBundleShortVersionString": "0.2.2-alpha.2.local.1.0",
                            "CFBundleExecutable": "DeepSeek Harness",
                        }
                    )
                )
                (app / "Contents" / "MacOS" / "DeepSeek Harness").write_text("fixture", encoding="utf-8")
            log.parent.mkdir(parents=True, exist_ok=True)
            log.write_text(f"DESKTOP_PACKAGING_RECORD {run_dir}\n", encoding="utf-8")
            if write_run_json:
                (run_dir / "run.json").write_text(
                    json.dumps(
                        {
                            "commit": self.fx.commit,
                            "dirty": False,
                            "node": node,
                            "version": "0.2.2-alpha.2.local.1.0",
                            "target": "mac-arm64",
                            "unsigned": True,
                            "directory": True,
                            "prepareOnly": False,
                        }
                    ) + "\n",
                    encoding="utf-8",
                )
                (run_dir / "result.json").write_text(json.dumps({"success": success}) + "\n", encoding="utf-8")
                (run_dir / "events.jsonl").write_text(
                    json.dumps(
                        {
                            "type": "stage-end",
                            "stage": "exec tsx scripts/smoke-packaged-runtime.ts --unsigned",
                            "code": 1 if bad_stage else 0,
                            "signal": None,
                            "timedOut": bad_stage,
                            "fatalObserved": bad_stage,
                            "launchError": bad_stage,
                            "outputError": bad_stage,
                            "terminationError": bad_stage,
                        }
                    ) + "\n",
                    encoding="utf-8",
                )
        return fake

    def test_receipt_rejects_non_unique_later_branch_run(self) -> None:
        module = self._module()
        runs = self.fx.worktree / "apps/desktop/.desktop-build/packaging-runs"
        good = runs / "run-good"
        later = runs / "run-later-bad"
        good.mkdir(parents=True)
        (good / "run.json").write_text(json.dumps({"node": "v24.9.0"}) + "\n", encoding="utf-8")
        (good / "result.json").write_text(json.dumps({"success": True}) + "\n", encoding="utf-8")
        event = {
            "type": "stage-end",
            "stage": "exec tsx scripts/smoke-packaged-runtime.ts --unsigned",
            "code": 0,
            "signal": None,
            "timedOut": False,
            "fatalObserved": False,
            "launchError": False,
            "outputError": False,
            "terminationError": False,
        }
        (good / "events.jsonl").write_text(json.dumps(event) + "\n", encoding="utf-8")
        later.mkdir()
        (later / "run.json").write_text("{}\n", encoding="utf-8")
        (later / "result.json").write_text(json.dumps({"success": False}) + "\n", encoding="utf-8")
        with self.assertRaisesRegex(RuntimeError, "not unique"):
            module.verify_packaging_receipt(str(good), self.fx.worktree)

    def test_smoke_missing_flag_does_not_publish(self) -> None:
        module = self._module()
        runs = self.fx.worktree / "apps/desktop/.desktop-build/packaging-runs"
        run = runs / "run-missing-flag"
        run.mkdir(parents=True)
        (run / "run.json").write_text(json.dumps({"node": "v24.9.0"}) + "\n", encoding="utf-8")
        (run / "result.json").write_text(json.dumps({"success": True}) + "\n", encoding="utf-8")
        event = {
            "type": "stage-end",
            "stage": "exec tsx scripts/smoke-packaged-runtime.ts --unsigned",
            "code": 0,
            "signal": None,
            "fatalObserved": False,
            "launchError": False,
            "outputError": False,
            "terminationError": False,
        }
        (run / "events.jsonl").write_text(json.dumps(event) + "\n", encoding="utf-8")
        with self.assertRaisesRegex(RuntimeError, "smoke receipt"):
            module.verify_packaging_receipt(str(run), self.fx.worktree)

    def test_smoke_result_false_does_not_publish(self) -> None:
        module = self._module()
        app = self._publish_app()
        outdir = self.fx.root / "deliver"
        output = outdir / "candidate.zip"
        args = self._publish_args(output)
        preflight = self._publish_preflight(output)
        with mock.patch.object(module, "run_checked", self._run_checked_record(success=False)), \
             mock.patch.object(module, "find_app", lambda worktree, node: app), \
             mock.patch.object(module, "verify_app", lambda app, version: None):
            rc = module.run_build(args, self.fx.worktree, preflight)
        self.assertEqual(rc, 3)
        self.assertFalse(output.exists())

    def test_smoke_stage_failure_flag_does_not_publish(self) -> None:
        module = self._module()
        app = self._publish_app()
        outdir = self.fx.root / "deliver"
        output = outdir / "candidate.zip"
        args = self._publish_args(output)
        preflight = self._publish_preflight(output)
        with mock.patch.object(module, "run_checked", self._run_checked_record(bad_stage=True)), \
             mock.patch.object(module, "find_app", lambda worktree, node: app), \
             mock.patch.object(module, "verify_app", lambda app, version: None):
            rc = module.run_build(args, self.fx.worktree, preflight)
        self.assertEqual(rc, 3)
        self.assertFalse(output.exists())

    def test_missing_packaging_run_record_does_not_publish(self) -> None:
        module = self._module()
        app = self._publish_app()
        outdir = self.fx.root / "deliver"
        output = outdir / "candidate.zip"
        args = self._publish_args(output)
        preflight = self._publish_preflight(output)
        with mock.patch.object(module, "run_checked", self._run_checked_record(write_run_json=False)), \
             mock.patch.object(module, "find_app", lambda worktree, node: app), \
             mock.patch.object(module, "verify_app", lambda app, version: None):
            rc = module.run_build(args, self.fx.worktree, preflight)
        self.assertEqual(rc, 3)
        self.assertFalse(output.exists())

    def test_packaging_run_node_mismatch_does_not_publish(self) -> None:
        module = self._module()
        app = self._publish_app()
        outdir = self.fx.root / "deliver"
        output = outdir / "candidate.zip"
        args = self._publish_args(output)
        preflight = self._publish_preflight(output)
        with mock.patch.object(module, "run_checked", self._run_checked_record(node="v24.8.0")), \
             mock.patch.object(module, "find_app", lambda worktree, node: app), \
             mock.patch.object(module, "verify_app", lambda app, version: None):
            rc = module.run_build(args, self.fx.worktree, preflight)
        self.assertEqual(rc, 3)
        self.assertFalse(output.exists())

    def test_signature_failure_does_not_publish(self) -> None:
        module = self._module()
        app = self._publish_app()
        outdir = self.fx.root / "deliver"
        output = outdir / "candidate.zip"
        args = self._publish_args(output)
        preflight = self._publish_preflight(output)
        with mock.patch.object(module, "run_checked", self._run_checked_mock()), \
             mock.patch.object(module, "find_app", lambda worktree, node: app), \
             mock.patch.object(module, "verify_app", side_effect=RuntimeError("codesign verification failed")):
            rc = module.run_build(args, self.fx.worktree, preflight)
        self.assertEqual(rc, 3)
        self.assertFalse(output.exists())
        self.assertFalse((outdir / "candidate.zip.sha256").exists())
        self.assertFalse((outdir / "candidate.zip.provenance.json").exists())

    def test_corrupt_zip_member_does_not_publish(self) -> None:
        module = self._module()
        app = self._publish_app()
        outdir = self.fx.root / "deliver"
        output = outdir / "candidate.zip"
        args = self._publish_args(output)
        preflight = self._publish_preflight(output)
        real_run = module.subprocess.run

        def fake_ditto(command, **kwargs):
            if command and command[0] == "/usr/bin/ditto":
                target = Path(command[-1])
                with zipfile.ZipFile(target, "w", zipfile.ZIP_STORED) as archive:
                    archive.writestr("member.txt", b"hello")
                data = bytearray(target.read_bytes())
                # Corrupt the first local file data byte; central CRC stays the original.
                data[30 + len("member.txt") + 5] ^= 0xFF
                target.write_bytes(data)
                return subprocess.CompletedProcess(command, 0, "", "")
            return real_run(command, **kwargs)

        with mock.patch.object(module, "run_checked", self._run_checked_mock()), \
             mock.patch.object(module, "find_app", lambda worktree, node: app), \
             mock.patch.object(module, "verify_app", lambda app, version: None), \
             mock.patch.object(module.subprocess, "run", side_effect=fake_ditto):
            rc = module.run_build(args, self.fx.worktree, preflight)
        self.assertEqual(rc, 3)
        self.assertFalse(output.exists())
        self.assertFalse((outdir / "candidate.zip.sha256").exists())
        self.assertFalse((outdir / "candidate.zip.provenance.json").exists())

    def test_concurrent_existing_output_not_overwritten(self) -> None:
        module = self._module()
        app = self._publish_app()
        outdir = self.fx.root / "deliver"
        outdir.mkdir(mode=0o700)
        output = outdir / "candidate.zip"
        output.write_bytes(b"existing winner")
        args = self._publish_args(output)
        preflight = self._publish_preflight(output)
        before = output.read_bytes()
        with mock.patch.object(module, "run_checked", self._run_checked_mock()), \
             mock.patch.object(module, "find_app", lambda worktree, node: app), \
             mock.patch.object(module, "verify_app", lambda app, version: None):
            rc = module.run_build(args, self.fx.worktree, preflight)
        self.assertEqual(rc, 3)
        self.assertEqual(output.read_bytes(), before)
        self.assertFalse((outdir / "candidate.zip.sha256").exists())
        self.assertFalse((outdir / "candidate.zip.provenance.json").exists())

    def test_actual_pnpm_version_mismatch_is_rejected(self) -> None:
        self.fx.make_ready()
        module = self._module()
        preflight = {
            "tools": {
                "node": "v24.9.0",
                "nodePath": str(self.fx.node),
                "pnpmPath": str(self.fx.pnpm),
                "pnpmPin": "11.28.5",
            }
        }
        mismatch = subprocess.CompletedProcess([str(self.fx.node), str(self.fx.pnpm), "--version"], 0, "10.0.0\n", "")
        with mock.patch.object(module.subprocess, "run", return_value=mismatch):
            with self.assertRaisesRegex(module.PreflightError, "does not equal candidate pin"):
                module.verify_pnpm_runtime(preflight, {})

    def test_node_path_in_build_env(self) -> None:
        self.fx.make_ready()
        module = self._module()
        run_root = self.fx.root / "run-root"
        run_root.mkdir(mode=0o700)
        env = module.private_env(
            run_root,
            self.fx.cache,
            "/fixture/node/include",
            "/fixture/node/bin",
        )
        self.assertEqual(env["PATH"].split(":")[0], "/fixture/node/bin")
        self.assertEqual(env["npm_config_nodedir"], "/fixture/node/include")

    def test_cli_build_real_pipeline_small_zip(self) -> None:
        """Full CLI path: parser -> main build -> check_exclusive -> run_build -> real small ZIP.

        Only production pnpm/package execution, capacity, and Mac artifact tools are mocked.
        The CLI under test is invoked through its real parser and main().
        """
        self.fx.make_ready()
        deliver = self.fx.root / "deliver"
        output = deliver / "DeepSeekHarness-0.2.2-alpha.2.local.1.0-cli.zip"
        scratch = self.fx.root / "scratch"
        scratch.mkdir(mode=0o700)
        module = self._module()
        argv = [
            "build",
            "--worktree", str(self.fx.worktree),
            "--commit", self.fx.commit,
            "--version", "0.2.2-alpha.2.local.1.0",
            "--output", str(output),
            "--scratch-root", str(scratch),
            "--cache-root", str(self.fx.cache),
            "--node", str(self.fx.node),
            "--pnpm", str(self.fx.pnpm),
            "--headers", str(self.fx.ready_headers),
        ]
        with mock.patch.object(module.shutil, "disk_usage", return_value=types.SimpleNamespace(total=0, used=0, free=25 * 1024 ** 3)), \
             mock.patch.object(module, "run_checked", self._run_checked_mock(create_app=True)), \
             mock.patch.object(module, "find_app", lambda worktree, node: worktree / "apps/desktop/.desktop-build/targets/mac-arm64/unsigned-artifacts/mac-arm64/DeepSeek Harness.app"), \
             mock.patch.object(module, "verify_app", lambda app, version: None):
            rc = module.main(argv)
        self.assertEqual(rc, 0)
        self.assertTrue(output.is_file())
        self.assertFalse(deliver.exists() and not output.exists())
        digest = hashlib.sha256(output.read_bytes()).hexdigest()
        self.assertEqual((Path(str(output) + ".sha256")).read_text(encoding="utf-8"), f"{digest}  {output.name}\n")
        provenance = json.loads(Path(str(output) + ".provenance.json").read_text(encoding="utf-8"))
        self.assertEqual(provenance["source"]["commit"], self.fx.commit)
        self.assertEqual(provenance["artifact"]["sha256"], digest)
        with zipfile.ZipFile(output) as archive:
            self.assertIsNone(archive.testzip())

    def test_synthetic_positive_check_is_non_product(self) -> None:
        """NON-PRODUCT: in-process positive check with mocked capacity only."""
        self.fx.make_ready()
        spec = importlib.util.spec_from_file_location("local_candidate_under_test", CLI)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        args = types.SimpleNamespace(
            worktree=self.fx.worktree,
            commit=self.fx.commit,
            version="0.2.2-alpha.2.local.1.0",
            output=None,
            cache_root=self.fx.cache,
            scratch_root=None,
            home=self.fx.home,
            tmp=self.fx.tmp,
            min_free_gib=20,
            node=self.fx.node,
            pnpm=self.fx.pnpm,
            headers=self.fx.ready_headers,
        )
        before = self.fx.tree_hashes()
        with mock.patch.object(
            module.shutil,
            "disk_usage",
            return_value=types.SimpleNamespace(total=0, used=0, free=25 * 1024 ** 3),
        ):
            top, preflight = module.check_exclusive(args, build=False)
        self.assertEqual(top, self.fx.worktree.resolve())
        self.assertEqual(preflight["version"], args.version)
        self.assertEqual(self.fx.tree_hashes(), before)
        self.assertFalse(self.fx.marker.exists())


if __name__ == "__main__":
    unittest.main(verbosity=2)
