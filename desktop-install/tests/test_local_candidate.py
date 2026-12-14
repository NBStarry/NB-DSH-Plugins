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
                    "version": "0.2.3-alpha.3",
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
        self.pnpm = root / "fake-pnpm.cjs"
        self.marker = root / "build-invoked"
        _write_executable(
            self.node,
            "#!/bin/sh\n"
            "if [ \"$1\" = --version ]; then echo v24.22.3; exit 0; fi\n"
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
        self.ready_headers = self.root / "headers" / "24.22.3" / "include" / "node"
        self.ready_headers.mkdir(parents=True)
        (self.ready_headers / "node.h").write_text("/* fixture */\n", encoding="utf-8")
        (self.ready_headers / "node_api.h").write_text("/* Node-API fixture */\n", encoding="utf-8")
        (self.ready_headers / "config.gypi").write_text("{}\n", encoding="utf-8")
        (self.ready_headers / "node_version.h").write_text(
            "#define NODE_MAJOR_VERSION 24\n#define NODE_MINOR_VERSION 22\n#define NODE_PATCH_VERSION 3\n",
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
            version="0.2.3-alpha.3.local.1.0",
            output=None,
            cache_root=self.cache,
            scratch_root=None,
            home=self.home,
            tmp=self.tmp,
            min_free_gib=20, include_cua=False, proxy=None,
            node=self.node,
            pnpm=self.pnpm,
            headers=self.ready_headers,
        )

    def add_cua_source(self) -> Path:
        native = self.worktree / "packages/computer-use/cua-macos/native"
        native.mkdir(parents=True)
        (native / "build_app.py").touch()
        (native / ".gitignore").write_text("bin/\n")
        self.git("add", "packages")
        self.git("commit", "-m", "CUA fixture")
        self.commit = self.git("rev-parse", "HEAD").strip()
        return native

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
            "--version", "0.2.3-alpha.3.local.1.0",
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

    def test_node_requires_supported_24_release(self) -> None:
        self.fx.make_ready()
        for version in ("v24.22.2", "v24.22.3-rc.1", "v26.13.1"):
            with self.subTest(version=version):
                _write_executable(self.fx.node, f"#!/bin/sh\necho {version}\n")
                self._check_error(self.fx.args(), r"Node 24\.22\.3\+")

    def test_local_version_format_unchanged(self) -> None:
        module = self._module()
        validate = module.validate_version
        for product, candidate in (("0.2.3-alpha.3", "0.2.3-alpha.3.local.1.0"), ("0.2.3", "0.2.3-test.local.1.0")):
            with self.subTest(candidate=candidate):
                self.assertEqual(validate(candidate, product), candidate)
        with self.assertRaises(module.PreflightError):
            validate("0.2.3-alpha.3.20261202.1.1", "0.2.3-alpha.3")

    def test_cua_preflight_requires_source_and_no_stale_output(self) -> None:
        self.fx.make_ready()
        args = self.fx.args()
        args.include_cua = True
        self._check_error(args, "CUA native build script is missing")
        native = self.fx.add_cua_source()
        args.commit = self.fx.commit
        (native / "bin").mkdir()
        self._check_error(args, "stale/shared CUA native output")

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
                    "CFBundleShortVersionString": "0.2.3-alpha.3.local.1.0",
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

    def test_cua_bundle_policy_and_receipt(self):
        m = self._module(); app = self._fake_app(); ver = '0.2.3-alpha.3.local.1.0'
        base = app / 'Contents/Resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh-cua-macos/native/bin/darwin-arm64'
        generation = 'a' * 64
        helper = base / generation / 'DSH Computer Use.app'
        current = base / 'current.json'
        exe = helper / 'Contents/MacOS/dsh-cua-native'
        cast = helper / 'Contents/Helpers/dsh-app-cast-helper'
        cast_arch = 'arm64'; cast_signature = 'Signature=adhoc'
        info = helper / 'Contents/Info.plist'
        bid = 'com.deepseek.harness.computer-use'
        meta = dict(CFBundleIdentifier=bid, CFBundleExecutable=exe.name)
        arch = 'arm64'; signature = 'Signature=adhoc'; checked = []
        def native(args, **kw):
            path = Path(args[-1]); tool = args[0]
            if tool == '/usr/bin/lipo':
                self.assertIn('-archs',args)
                return subprocess.CompletedProcess(args, 0, arch if path == exe else cast_arch if path == cast else 'arm64', '')
            self.assertEqual(tool, '/usr/bin/codesign')
            if '--verify' in args:
                self.assertIn('--strict',args); checked.append(path)
                return subprocess.CompletedProcess(args,0,'','')
            return subprocess.CompletedProcess(args,0,'',signature if path == helper else cast_signature if path == cast else 'Signature=adhoc')
        with mock.patch.object(m.subprocess,'run',side_effect=native):
            self.assertIsNone(m.verify_app(app,ver))
            with self.assertRaises(RuntimeError):m.verify_app(app,ver,True)
            exe.parent.mkdir(parents=True); exe.write_bytes(bytes.fromhex('cffaedfe')+bytes(32)); exe.chmod(0o755)
            info.write_bytes(plistlib.dumps(meta))
            with self.assertRaisesRegex(RuntimeError, 'CUA helper receipt'):
                m.verify_app(app, ver, True)
            current.write_text(json.dumps({'bundle': 'b' * 64}))
            with self.assertRaisesRegex(RuntimeError, 'does not select'):
                m.verify_app(app, ver, True)
            for selection in ([], {'bundle': 'bad'}, {'bundle': generation, 'extra': True}):
                current.write_text(json.dumps(selection))
                with self.assertRaisesRegex(RuntimeError, 'invalid CUA helper generation receipt'):
                    m.verify_app(app, ver, True)
            current.write_text(json.dumps({'bundle': generation}))
            with self.assertRaisesRegex(RuntimeError, 'real packaged files'):
                m.verify_app(app, ver, True)
            cast.parent.mkdir(); cast.write_bytes(exe.read_bytes()); cast.chmod(0o755)
            cast_arch = 'x86_64'
            with self.assertRaisesRegex(RuntimeError, 'thin arm64'):
                m.verify_app(app, ver, True)
            cast_arch = 'arm64'; cast_signature = 'Authority=Developer ID Application'
            with self.assertRaisesRegex(RuntimeError, 'not ad-hoc'):
                m.verify_app(app, ver, True)
            cast_signature = 'Signature=adhoc'
            self.assertEqual(m.verify_app(app, ver, True), {
                'bundleId': bid, 'arch': 'arm64', 'executableSha256': hashlib.sha256(exe.read_bytes()).hexdigest(),
                'generation': generation,
            })
            self.assertIn(helper,checked)
            self.assertIn(cast, checked)
            with self.assertRaises(RuntimeError):m.verify_app(app,ver)
            for k in meta:
                info.write_bytes(plistlib.dumps(dict(meta, **{k:'wrong'})))
                with self.subTest(field=k),self.assertRaises(RuntimeError):m.verify_app(app,ver,True)
            info.write_bytes(plistlib.dumps(meta))
            for arch in ('x86_64','arm64 x86_64'):
                with self.subTest(arch=arch),self.assertRaises(RuntimeError):m.verify_app(app,ver,True)
            arch='arm64';signature='Authority=Developer ID Application'
            with self.assertRaises(RuntimeError):m.verify_app(app,ver,True)
            signature='Signature=adhoc'; exe.write_bytes(bytes.fromhex('cafebabe')+bytes(32))
            with self.assertRaises(RuntimeError):m.verify_app(app,ver,True)
            exe.write_bytes(bytes.fromhex('cffaedfe')+bytes(32))
            second = base / 'another' / helper.name; second.mkdir(parents=True)
            with self.assertRaises(RuntimeError):m.verify_app(app,ver,True)
            second.rmdir()
            wrong = app / 'Contents' / helper.name
            helper.rename(wrong)
            with self.assertRaises(RuntimeError):m.verify_app(app,ver,True)

    def test_codesign_failure_is_rejected(self) -> None:
        module = self._module()
        app = self._fake_app()
        with mock.patch.object(module.subprocess, "run", side_effect=[self._lipo_arm64(app), self._codesign(app, 1, "bad signature")]):
            with self.assertRaisesRegex(RuntimeError, "codesign verification failed"):
                module.verify_app(app, "0.2.3-alpha.3.local.1.0")

    def test_app_update_source_is_rejected(self) -> None:
        module = self._module()
        app = self._fake_app()
        (app / "Contents" / "Resources").mkdir()
        (app / "Contents" / "Resources" / "app-update.yml").write_text("feed: bad\n", encoding="utf-8")
        with mock.patch.object(module.subprocess, "run", side_effect=[self._lipo_arm64(app)]):
            with self.assertRaisesRegex(RuntimeError, "app-update.yml"):
                module.verify_app(app, "0.2.3-alpha.3.local.1.0")

    def test_dangling_app_update_symlink_is_rejected(self) -> None:
        module = self._module()
        app = self._fake_app()
        resources = app / "Contents" / "Resources"
        resources.mkdir()
        (resources / "app-update.yml").symlink_to(self.fx.root / "missing-update-source")
        with mock.patch.object(module.subprocess, "run", side_effect=[self._lipo_arm64(app)]):
            with self.assertRaisesRegex(RuntimeError, "app-update.yml"):
                module.verify_app(app, "0.2.3-alpha.3.local.1.0")

    def test_non_arm64_executable_is_rejected(self) -> None:
        module = self._module()
        app = self._fake_app()
        non_arm = subprocess.CompletedProcess(["/usr/bin/lipo"], 0, "x86_64\n", "")
        with mock.patch.object(module.subprocess, "run", side_effect=[non_arm]):
            with self.assertRaisesRegex(RuntimeError, "arm64"):
                module.verify_app(app, "0.2.3-alpha.3.local.1.0")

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
        proc = self.fx.run("check", "--version", "0.2.3-alpha.3")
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

    def test_scratch_socket_path_uses_bytes_and_fails_read_only(self) -> None:
        module = self._module()
        tail = f"/r00000000/t/tsx-{os.geteuid()}/999999.pipe"
        name_length = 103 - len(tail) - 1
        module.check_scratch_socket(Path("/" + "s" * name_length))
        with self.assertRaisesRegex(module.PreflightError, r"104 > 103 bytes"):
            module.check_scratch_socket(Path("/" + "s" * (name_length - 1) + "é"))
        self.fx.make_ready()
        scratch = self.fx.root / ("s" * 90)
        scratch.mkdir(mode=0o700)
        args = self.fx.args()
        args.scratch_root = scratch
        self._check_error(args, "--scratch-root is too long")
        self.assertEqual(list(scratch.iterdir()), [])
        self.assertFalse(self.fx.marker.exists())

    def test_build_missing_scratch_root_is_preflight_no_go(self) -> None:
        self.fx.make_ready()
        target = self.fx.root / "new-output" / "new-candidate.zip"
        args = self.fx.args()
        args.output = str(target)
        args.scratch_root = None
        self._check_error(args, "scratch-root", build=True)
        self.assertFalse(target.exists())
        self.assertFalse(self.fx.marker.exists())

    def test_builder_cache_check_is_read_only_and_pinned(self):
        self.fx.make_ready(); native = self.fx.add_cua_source(); m = self._module(); args = self.fx.args()
        builder = self.fx.cache / 'electron-builder'; icons = builder / 'icons@1.2.3/icons-bundle.tar.gz'
        with mock.patch.object(m.shutil,'disk_usage',return_value=types.SimpleNamespace(free=25*1024**3)):
            cfg = m.check_exclusive(args,build=False)[1]
            self.assertFalse(builder.exists()); self.assertFalse(cfg['includeCua']); self.assertIsNone(cfg['loopbackProxy'])
            self.assertEqual(cfg['electronBuilderCache'], {'path':str(builder),'iconsArchive':None})
            for url in ('http://127.0.0.1:1','http://localhost:65535'):
                argv = ['check','--worktree',str(self.fx.worktree),'--commit',self.fx.commit,'--version',args.version,
                        '--headers',str(args.headers),'--cache-root',str(self.fx.cache),'--node',str(args.node),
                        '--pnpm',str(args.pnpm),'--proxy',url,'--include-cua']
                with mock.patch('builtins.print') as report:
                    self.assertEqual(m.main(argv), 0)
                accepted = json.loads(report.call_args.args[0]);self.assertEqual(accepted['loopbackProxy'],url)
                self.assertTrue(accepted['includeCua']);self.assertFalse(builder.exists())
                self.assertFalse((native / 'bin').exists())
            icons.parent.mkdir(parents=True); icons.write_bytes(b'synthetic icons')
            self.assertEqual(m.ICONS_ARCHIVE_SHA256,'4e5bb546c9d3ab0c2bbacc22857467bf415f742a34c2be9dd138779d2fc066f9')
            with self.assertRaises(m.PreflightError):m.check_exclusive(args,build=False)
            expected = hashlib.sha256(icons.read_bytes()).hexdigest()
            with mock.patch.object(m,'ICONS_ARCHIVE_SHA256',expected):
                rec = m.check_exclusive(args,build=False)[1]['electronBuilderCache']
            self.assertEqual(rec['iconsArchive'],{'path':str(icons),'sha256':expected})
            self.assertEqual(icons.read_bytes(),b'synthetic icons')

    def test_cached_icon_tool_uses_commonjs_under_esm_ancestor(self):
        self.fx.make_ready()
        m = self._module()
        (self.root / 'package.json').write_bytes(b'{"type":"module"}\n')
        builder = self.fx.cache / 'electron-builder'
        marker = builder / 'package.json'
        tool = builder / 'icons@1.2.3/icon-tool.js'
        tool.parent.mkdir(parents=True)
        tool.write_text("console.log(require('node:path').basename(__filename));\n")
        node = ['/opt/homebrew/bin/node', str(tool)]
        m.inspect_electron_builder_cache(self.fx.cache)
        self.assertFalse(marker.exists())
        before = subprocess.run(node, capture_output=True, text=True, env=self.fx.env(), timeout=10)
        self.assertNotEqual(before.returncode, 0)
        self.assertIn('require is not defined', before.stderr)
        run = self.root / 'run'; run.mkdir(mode=0o700)
        previous = os.umask(0o002)
        try:
            env = m.private_env(run, self.fx.cache, '/n', '/bin')
        finally:
            os.umask(previous)
        self.assertEqual(env['CFFIXED_USER_HOME'], env['HOME'])
        for key in ('CLANG_MODULE_CACHE_PATH', 'SWIFTPM_MODULECACHE_OVERRIDE'):
            self.assertEqual(env[key], str(run / 'cua-clang-cache'))
        self.assertEqual(marker.stat().st_mode & 0o7777, 0o600)
        self.assertEqual(marker.read_bytes(), b'{"type":"commonjs"}\n')
        m.inspect_electron_builder_cache(self.fx.cache)
        self.assertEqual(subprocess.check_output(node, text=True, env=env, timeout=10), 'icon-tool.js\n')
        for conflict in (b'{"type":"module"}\n', b'{"type":"commonjs","extra":true}\n'):
            with self.subTest(conflict=conflict):
                marker.write_bytes(conflict)
                with self.assertRaises(m.PreflightError): m.inspect_electron_builder_cache(self.fx.cache)
                self.assertEqual(marker.read_bytes(), conflict)
                with self.assertRaises(m.PreflightError): m.private_env(run, self.fx.cache, '/n', '/bin')
                self.assertEqual(marker.read_bytes(), conflict)

    def test_run_checked_sets_child_umask_without_changing_parent(self):
        previous = os.umask(0o002)
        try:
            self._module().run_checked(['/bin/sh', '-c', 'mkdir child-dir && : > child-dir/file'],
                                       self.root, self.fx.env(), self.root / 'child.log')
            self.assertEqual(os.umask(0o002), 0o002)
            self.assertEqual((self.root / 'child-dir').stat().st_mode & 0o7777, 0o700)
            self.assertEqual((self.root / 'child-dir/file').stat().st_mode & 0o7777, 0o600)
        finally:
            os.umask(previous)

    def test_builder_cache_refuses_outside_symlinks(self):
        self.fx.make_ready(); m = self._module(); builder = self.fx.cache / 'electron-builder'
        outside = self.root / 'outside'; outside.mkdir(mode=0o700)
        sentinel = outside / 'keep'; sentinel.write_bytes(b'unchanged')
        builder.symlink_to(outside,target_is_directory=True)
        with self.assertRaises(m.PreflightError): m.check_exclusive(self.fx.args(),build=False)
        builder.unlink(); nested=builder/'inner';nested.mkdir(parents=True)
        (nested/'link').symlink_to(outside,target_is_directory=True)
        with self.assertRaises(m.PreflightError): m.check_exclusive(self.fx.args(),build=False)
        self.assertEqual(list(outside.iterdir()),[sentinel]); self.assertEqual(sentinel.read_bytes(),b'unchanged')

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
                        "node": "v24.22.3",
                        "version": "0.2.3-alpha.3.local.1.0",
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
                            "CFBundleShortVersionString": "0.2.3-alpha.3.local.1.0",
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
            version="0.2.3-alpha.3.local.1.0",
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
            "version": "0.2.3-alpha.3.local.1.0",
            "productVersion": "0.2.3-alpha.3",
            "lockSha256": "fixture-lock",
            "tools": {
                "node": "v24.22.3",
                "nodePath": str(self.fx.node),
                "pnpmPath": str(self.fx.pnpm),
                "headers": str(self.fx.ready_headers),
                "nodeDir": str(self.fx.ready_headers.parent.parent),
                "pnpm": "11.28.5",
                "pnpmPin": "11.28.5",
            },
            "electronCache": {"path": str(self.fx.electron_archive), "sha256": "fixture"},
            "electronBuilderCache": {"path": str(self.fx.cache / "electron-builder"), "iconsArchive": None},
            "loopbackProxy": None, "includeCua": False,
        }

    def _publish_app(self) -> Path:
        self.fx.make_ready()
        return self._fake_app(at_expected=True)

    def test_archive_publish_success_sidecar_provenance(self) -> None:
        module = self._module()
        app = self._publish_app()
        outdir = self.fx.root / "deliver"
        output = outdir / "DeepSeekHarness-0.2.3-alpha.3.local.1.0-fixture.zip"
        args = self._publish_args(output)
        preflight = self._publish_preflight(output)
        with mock.patch.object(module, "run_checked", self._run_checked_mock()), \
             mock.patch.object(module, "find_app", lambda worktree, node: app), \
             mock.patch.object(module, "verify_app", lambda app, version, include_cua=False: None):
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
        self.assertIs(provenance["packaging"]["includeCua"], False)
        self.assertNotIn("cuaPreparedGeneration", provenance["packaging"])
        self.assertIsNone(provenance["artifact"]["cuaHelper"])
        self.assertIsNone(provenance["toolchain"]["loopbackProxy"])
        self.assertNotIn("swiftToolchain", provenance["toolchain"])
        with zipfile.ZipFile(output) as archive:
            self.assertIsNone(archive.testzip())

    def _run_checked_record(self, write_run_json: bool = True, node: str = "v24.22.3", success: bool = True, bad_stage: bool = False, create_app: bool = False):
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
                            "CFBundleShortVersionString": "0.2.3-alpha.3.local.1.0",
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
                            "version": "0.2.3-alpha.3.local.1.0",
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
        (good / "run.json").write_text(json.dumps({"node": "v24.22.3"}) + "\n", encoding="utf-8")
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
        (run / "run.json").write_text(json.dumps({"node": "v24.22.3"}) + "\n", encoding="utf-8")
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
             mock.patch.object(module, "verify_app", lambda app, version, include_cua=False: None):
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
             mock.patch.object(module, "verify_app", lambda app, version, include_cua=False: None):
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
             mock.patch.object(module, "verify_app", lambda app, version, include_cua=False: None):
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
             mock.patch.object(module, "verify_app", lambda app, version, include_cua=False: None):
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
             mock.patch.object(module, "verify_app", lambda app, version, include_cua=False: None), \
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
             mock.patch.object(module, "verify_app", lambda app, version, include_cua=False: None):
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
                "node": "v24.22.3",
                "nodePath": str(self.fx.node),
                "pnpmPath": str(self.fx.pnpm),
                "pnpmPin": "11.28.5",
            }
        }
        mismatch = subprocess.CompletedProcess([str(self.fx.node), str(self.fx.pnpm), "--version"], 0, "10.0.0\n", "")
        with mock.patch.object(module.subprocess, "run", return_value=mismatch):
            with self.assertRaisesRegex(module.PreflightError, "does not equal candidate pin"):
                module.verify_pnpm_runtime(preflight, {})

    def test_node_api_header_required(self):
        self.fx.make_ready()
        (self.fx.ready_headers / 'node_api.h').unlink()
        self._check_error(self.fx.args(), 'node_api.h')

    def test_node_prefix_only_when_adjacent_headers_absent(self):
        self.fx.make_ready()
        m = self._module()
        run = self.root / 'run'; run.mkdir(mode=0o700)
        original = self.root / 'node-install/bin/node'
        original.parent.mkdir(parents=True)
        # Probe the real Node execPath, not argv[0] or the PATH string.
        shutil.copy2('/opt/homebrew/bin/node', original)
        staged, prefix = m.stage_node(original, self.fx.ready_headers, run)
        self.assertEqual(prefix, run / 'node-prefix')
        self.assertEqual(staged, prefix / 'bin/node')
        self.assertFalse(staged.is_symlink())
        self.assertEqual(staged.stat().st_mode & 0o777, 0o755)
        self.assertEqual(hashlib.sha256(staged.read_bytes()).digest(), hashlib.sha256(original.read_bytes()).digest())
        # Homebrew's Node dynamically links libnode relative to its original prefix.
        env = dict(self.fx.env(), DYLD_LIBRARY_PATH=str(Path('/opt/homebrew/bin/node').resolve().parents[1] / 'lib'))
        invoked = Path(subprocess.check_output([str(staged), '-p', 'process.execPath'], text=True, env=env).strip())
        self.assertEqual(invoked, staged)
        linked = invoked.parent.parent / 'include/node'
        self.assertTrue(linked.is_symlink())
        self.assertEqual(linked.resolve(strict=True), self.fx.ready_headers)
        self.assertTrue((linked / 'node_api.h').is_file())
        adjacent = original.parent.parent / 'include/node'; adjacent.mkdir(parents=True)
        (adjacent / 'node_api.h').write_text('existing')
        run2 = self.root / 'unused'; run2.mkdir(mode=0o700)
        self.assertEqual(m.stage_node(original, self.fx.ready_headers, run2), (original, None))
        self.assertEqual(list(run2.iterdir()), [])

    def _swift_fixture(self) -> Path:
        root = self.root / "release.xctoolchain"
        (root / "usr/bin").mkdir(parents=True)
        (root / "Info.plist").write_bytes(plistlib.dumps({"CFBundleIdentifier": "org.swift.fixture"}))
        _write_executable(root / "usr/bin/swift-driver", "#!/bin/sh\nexit 1\n")
        (root / "usr/bin/swift").symlink_to("swift-driver")
        return root

    def test_swift_toolchain_rejects_invalid_inputs_before_xcrun(self):
        m = self._module()
        root = self._swift_fixture()
        info, swift = root / "Info.plist", root / "usr/bin/swift"
        with mock.patch.object(m, "probe_swift") as probe:
            for path in (self.root, self.root / "absent.xctoolchain", Path("relative.xctoolchain")):
                with self.subTest(path=path), self.assertRaises(m.PreflightError):
                    m.validate_swift_toolchain(str(path), None)
            valid = info.read_bytes()
            for invalid in (b"not a plist", plistlib.dumps([]), plistlib.dumps({}),
                            plistlib.dumps({"CFBundleIdentifier": "org.swift.fake,default"})):
                info.write_bytes(invalid)
                with self.subTest(data=invalid), self.assertRaises(m.PreflightError):
                    m.validate_swift_toolchain(str(root), None)
            info.write_bytes(valid)
            swift.chmod(0o600)
            with self.assertRaisesRegex(m.PreflightError, "Swift driver"):
                m.validate_swift_toolchain(str(root), None)
            swift.unlink()
            swift.symlink_to(sys.executable)
            with self.assertRaisesRegex(m.PreflightError, "Swift driver"):
                m.validate_swift_toolchain(str(root), None)
            probe.assert_not_called()

    def test_swift_selection_requires_exact_driver_and_version(self):
        m = self._module()
        root = self._swift_fixture()
        driver = str(root / "usr/bin/swift")
        version = "Apple Swift version 6.1.3 (swift-6.1.3-RELEASE)"
        def reply(text, code=0):
            return subprocess.CompletedProcess([], code, text, "")
        with mock.patch.object(m.subprocess, "run", side_effect=[reply(driver), reply(version + "\nTarget: arm64")]) as call:
            selected = m.validate_swift_toolchain(str(root), None)
        self.assertEqual(selected, {"path": str(root), "bundleId": "org.swift.fixture", "version": version})
        self.assertEqual([c.args[0] for c in call.call_args_list], [
            ["/usr/bin/xcrun", "--find", "swift"], ["/usr/bin/xcrun", "swift", "--version"]])
        for c in call.call_args_list:
            self.assertEqual(c.kwargs["env"]["TOOLCHAINS"], "org.swift.fixture")
            self.assertEqual(c.kwargs["env"]["EXTERNAL_TOOLCHAINS_DIR"], str(self.root))
        for replies in ([reply("/usr/bin/swift")], [reply(driver), reply("unknown")], [reply(driver), reply("", 1)]):
            with mock.patch.object(m.subprocess, "run", side_effect=replies), self.assertRaises(m.PreflightError):
                m.validate_swift_toolchain(str(root), None)

    def test_swift_drift_blocks_both_build_stages(self):
        self.fx.make_ready()
        m = self._module()
        output = self.root / "deliver/candidate.zip"
        preflight = self._publish_preflight(output)
        preflight["swiftToolchain"] = {"path": str(self._swift_fixture()), "bundleId": "org.swift.fixture",
                                       "version": "Swift version 6.1.3"}
        with mock.patch.object(m, "probe_swift", return_value="Swift version 6.0.3"), \
             mock.patch.object(m, "run_checked") as build, mock.patch("sys.stderr"):
            self.assertEqual(m.run_build(self._publish_args(output), self.fx.worktree, preflight), m.EXIT_PREFLIGHT)
        build.assert_not_called()
        self.assertFalse(output.parent.exists())

    def test_proxy_environment_is_opt_in(self):
        self.fx.make_ready()
        m = self._module(); run = self.root / 'run'; run.mkdir(mode=0o700)
        url = 'http://127.0.0.1:7890'
        keys = ('HTTP_PROXY','HTTPS_PROXY','http_proxy','https_proxy','GLOBAL_AGENT_HTTP_PROXY','GLOBAL_AGENT_HTTPS_PROXY')
        skip = ('NO_PROXY', 'no_proxy', 'GLOBAL_AGENT_NO_PROXY')
        extra = ('ALL_PROXY', 'all_proxy', 'NODE_USE_ENV_PROXY', 'ELECTRON_GET_USE_PROXY', 'DSH_DESKTOP_INCLUDE_CUA',
                 'TOOLCHAINS', 'EXTERNAL_TOOLCHAINS_DIR')
        with mock.patch.dict(os.environ, dict.fromkeys(keys+skip+extra, 'untrusted')):
            env = m.private_env(run,self.fx.cache,'/n','/bin')
            self.assertTrue(set(keys+skip+extra).isdisjoint(env))
            env = m.private_env(run,self.fx.cache,'/n','/bin',proxy=url)
            for k in keys: self.assertEqual(env[k], url, k)
            for k in skip: self.assertEqual(env[k], '127.0.0.1,localhost,::1', k)
            self.assertEqual(env['NODE_USE_ENV_PROXY'], '1')
            self.assertEqual(env['ELECTRON_GET_USE_PROXY'], 'true')
            self.assertNotIn('DSH_DESKTOP_INCLUDE_CUA', env)
            self.assertNotIn('ALL_PROXY',env)
        builder = self.fx.cache / 'electron-builder'
        self.assertEqual(env['ELECTRON_BUILDER_CACHE'], str(builder))
        self.assertEqual(builder.stat().st_mode & 0o777, 0o700)

    def test_proxy_cli_rejects_without_echoing_credentials(self):
        self.fx.make_ready()
        for url in ('https://localhost:80','http://localhost:0','http://localhost:65536','http://localhost',
                    'http://localhost:80/','http://localhost:80?x','http://localhost:80#x','http://localhost:80\n',
                    'http://localhost:８０','http://192.0.2.1:80','http://localhost.example:80',
                    'http://user:do-not-echo@127.0.0.1:80'):
            with self.subTest(url=url):
                result = self.fx.run('check','--proxy',url,'--headers',str(self.fx.ready_headers))
                self.assert_no_go(result)
                self.assertIn('proxy',result.stderr.lower())
                self.assertNotIn('do-not-echo',result.stderr+result.stdout)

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
        output = deliver / "DeepSeekHarness-0.2.3-alpha.3.local.1.0-cli.zip"
        scratch = self.fx.root / "scratch"
        scratch.mkdir(mode=0o700)
        module = self._module()
        argv = [
            "build",
            "--worktree", str(self.fx.worktree),
            "--commit", self.fx.commit,
            "--version", "0.2.3-alpha.3.local.1.0",
            "--output", str(output),
            "--scratch-root", str(scratch),
            "--cache-root", str(self.fx.cache),
            "--node", str(self.fx.node),
            "--pnpm", str(self.fx.pnpm),
            "--headers", str(self.fx.ready_headers),
        ]
        native = self.fx.add_cua_source()
        argv[argv.index("--commit") + 1] = self.fx.commit
        proxy = "http://localhost:65535"
        swift = self._swift_fixture()
        version = "Apple Swift version 6.1.3 (swift-6.1.3-RELEASE)"
        argv.extend(["--include-cua", "--proxy", proxy, "--swift-toolchain", str(swift)])
        generation = "a" * 64
        helper = {"bundleId": "com.deepseek.harness.computer-use", "executableSha256": "c" * 64,
                  "arch": "arm64", "generation": generation}
        stages = []
        def package(command, cwd, env, log, guard=None):
            self.assertEqual(env["HTTPS_PROXY"], proxy)
            self.assertEqual(env["TOOLCHAINS"], "org.swift.fixture")
            self.assertEqual(env["EXTERNAL_TOOLCHAINS_DIR"], str(swift.parent))
            self.assertNotIn("DSH_DESKTOP_INCLUDE_CUA", env)
            if log.name == "cua-build.log":
                stages.append("cua")
                self.assertEqual(command, [
                    "/usr/bin/xcrun", "python3", str(native / "build_app.py"),
                    "--arch", "arm64", "--variant", "release", "--identity", "-",
                    "--scratch-path", str(log.parent.parent / "cua-swift"),
                    "--output-directory", str(native / "bin/darwin-arm64"),
                ])
                self.assertEqual(Path(env["HOME"]), log.parent.parent / "home")
                self.assertEqual(Path(env["TMPDIR"]), log.parent.parent / "t")
                self.assertEqual(env["CFFIXED_USER_HOME"], env["HOME"])
                for key in ("CLANG_MODULE_CACHE_PATH", "SWIFTPM_MODULECACHE_OVERRIDE"):
                    self.assertEqual(Path(env[key]), log.parent.parent / "cua-clang-cache")
                self.assertNotIn("CSC_LINK", env)
                self.assertNotIn("APPLE_ID", env)
                self.assertEqual(cwd, self.fx.worktree)
                self.assertIsNotNone(guard)
                native_output = native / "bin/darwin-arm64"
                native_output.mkdir(parents=True)
                (native_output / "current.json").write_text(json.dumps({"bundle": generation}))
                return
            stages.append("package")
            self.assertEqual(env["CFFIXED_USER_HOME"], env["HOME"])
            for key in ("CLANG_MODULE_CACHE_PATH", "SWIFTPM_MODULECACHE_OVERRIDE"):
                self.assertEqual(Path(env[key]), log.parent.parent / "cua-clang-cache")
            self.assertEqual(Path(env["TMPDIR"]), log.parent.parent / "t")
            self.assertRegex(log.parent.parent.name, r"^r[a-z0-9_]{8}$")
            node = Path(command[0]); self.assertEqual(node, log.parent.parent / "node-prefix/bin/node")
            self.assertEqual(Path(env["PATH"].split(":")[0]), node.parent)
            self._run_checked_mock(create_app=True)(command, cwd, env, log, guard)
        def verified(app, version, include_cua=False):
            self.assertTrue(include_cua)
            return helper
        with mock.patch.object(module.shutil, "disk_usage", return_value=types.SimpleNamespace(total=0, used=0, free=25 * 1024 ** 3)), \
             mock.patch.object(module, "probe_swift", return_value=version) as probe, \
             mock.patch.object(module, "run_checked", package), \
             mock.patch.object(module, "check_scratch_socket") as socket_preflight, \
             mock.patch.object(module, "find_app", lambda worktree, node: worktree / "apps/desktop/.desktop-build/targets/mac-arm64/unsigned-artifacts/mac-arm64/DeepSeek Harness.app"), \
             mock.patch.object(module, "verify_app", verified):
            rc = module.main(argv)
        self.assertEqual(rc, 0)
        self.assertEqual(stages, ["cua", "package"])
        self.assertEqual(probe.call_count, 2)
        socket_preflight.assert_called_once_with(scratch)
        self.assertTrue(output.is_file())
        self.assertFalse(deliver.exists() and not output.exists())
        digest = hashlib.sha256(output.read_bytes()).hexdigest()
        self.assertEqual((Path(str(output) + ".sha256")).read_text(encoding="utf-8"), f"{digest}  {output.name}\n")
        provenance = json.loads(Path(str(output) + ".provenance.json").read_text(encoding="utf-8"))
        self.assertEqual(provenance["source"]["commit"], self.fx.commit)
        self.assertEqual(provenance["artifact"]["sha256"], digest)
        self.assertIs(provenance["packaging"]["includeCua"], True)
        self.assertEqual(provenance["packaging"]["cuaPreparedGeneration"], generation)
        self.assertEqual(provenance["artifact"]["cuaHelper"], helper)
        self.assertEqual(provenance["toolchain"]["loopbackProxy"], proxy)
        self.assertEqual(provenance["toolchain"]["swiftToolchain"], {
            "path": str(swift), "bundleId": "org.swift.fixture", "version": version})
        self.assertEqual(Path(provenance["toolchain"]["nodeStagedPrefix"]), Path(provenance["runRoot"]) / "node-prefix")
        self.assertEqual(provenance["toolchain"]["electronBuilderCache"], {"path":str(self.fx.cache / "electron-builder"),"iconsArchive":None})
        with zipfile.ZipFile(output) as archive:
            self.assertIsNone(archive.testzip())

    def test_cua_generation_mismatch_blocks_archive(self) -> None:
        self.fx.make_ready()
        native = self.fx.add_cua_source()
        module = self._module()
        output = self.fx.root / "deliver" / "candidate.zip"
        args, preflight = self._publish_args(output), self._publish_preflight(output)
        preflight["includeCua"] = True
        source_receipt = native / "bin/darwin-arm64/current.json"
        prepared = "a" * 64
        packaged = "b" * 64

        def run(command, cwd, env, log, guard=None):
            if log.name == "cua-build.log":
                source_receipt.parent.mkdir(parents=True)
                source_receipt.write_text(json.dumps({"bundle": prepared}))
            else:
                # Capture must occur before packaging, not by re-reading the source afterward.
                source_receipt.write_text(json.dumps({"bundle": packaged}))

        with mock.patch.object(module, "run_checked", run), \
             mock.patch.object(module, "find_app", return_value=self._fake_app()), \
             mock.patch.object(module, "verify_app", return_value={"generation": packaged}), \
             mock.patch.object(module, "archive_zip") as archive, \
             mock.patch("sys.stderr") as stderr:
            self.assertEqual(module.run_build(args, self.fx.worktree, preflight), module.EXIT_BUILD)
        self.assertIn("packaged CUA helper generation does not match", stderr.write.call_args_list[0].args[0])
        archive.assert_not_called()
        self.assertFalse(output.parent.exists())

    def test_synthetic_positive_check_is_non_product(self) -> None:
        """NON-PRODUCT: in-process positive check with mocked capacity only."""
        self.fx.make_ready()
        spec = importlib.util.spec_from_file_location("local_candidate_under_test", CLI)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        args = types.SimpleNamespace(
            worktree=self.fx.worktree,
            commit=self.fx.commit,
            version="0.2.3-alpha.3.local.1.0",
            output=None,
            cache_root=self.fx.cache,
            scratch_root=None,
            home=self.fx.home,
            tmp=self.fx.tmp,
            min_free_gib=20, include_cua=False, proxy=None,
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
