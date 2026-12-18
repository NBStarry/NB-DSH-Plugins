"""Exercise mirror isolation in temporary directories without starting DSH."""
import importlib.util
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile
import unittest


HERE = Path(__file__).resolve().parents[2] / 'mirror-test'
NAMES = ('', 'home', 'tmp', 'dsh-home', 'agents-home', 'cache', 'config', 'data', 'workspace')


class MirrorPermissions(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.state = self.root / 'state'

    def check_modes(self, prepare):
        for existing in (False, True):
            if existing:
                for name in NAMES:
                    (self.state / name).chmod(0o755)
            prepare()
            for name in NAMES:
                self.assertEqual(stat.S_IMODE((self.state / name).stat().st_mode), 0o700, name)

    def link_home(self):
        self.state.mkdir()
        target = self.root / 'other'
        target.mkdir()
        target.chmod(0o755)
        (self.state / 'home').symlink_to(target)
        return target

    @unittest.skipUnless(importlib.util.find_spec('yaml'), 'mirror.py requires PyYAML')
    def test_isolated_env(self):
        spec = importlib.util.spec_from_file_location('mirror', HERE / 'mirror.py')
        mirror = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mirror)
        mirror.STATE = self.state
        self.check_modes(mirror.isolated_env)
        self.assertEqual(mirror.isolated_env()['HOME'], str(self.state / 'home'))

        self.state = mirror.STATE = self.root / 'linked-state'
        target = self.link_home()
        with self.assertRaisesRegex(RuntimeError, 'symlink'):
            mirror.isolated_env()
        self.assertEqual(stat.S_IMODE(target.stat().st_mode), 0o755)

    def test_launcher(self):
        script = shutil.copy(HERE / 'start.sh', self.root)
        env = {'DSH_CLI': '/usr/bin/true', 'PATH': os.defpath}
        self.check_modes(lambda: subprocess.run(['/bin/bash', script], env=env, check=True))

    def test_launcher_refuses_symlink_before_chmod(self):
        target = self.link_home()
        script = shutil.copy(HERE / 'start.sh', self.root)
        result = subprocess.run(['/bin/bash', script], env={'DSH_CLI': '/usr/bin/true', 'PATH': os.defpath},
                                capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('symlink', result.stderr)
        self.assertEqual(stat.S_IMODE(target.stat().st_mode), 0o755)


if __name__ == '__main__':
    unittest.main()
