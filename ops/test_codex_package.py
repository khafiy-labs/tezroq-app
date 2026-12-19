import io
import pathlib
import tarfile
import tempfile
import unittest
from codex_package import REQUIRED, install

def package(names, prefix=''):
    stream=io.BytesIO()
    with tarfile.open(fileobj=stream,mode='w:gz') as archive:
        for name in names:
            item=tarfile.TarInfo(prefix+'bin/'+name)
            body=b'#!/bin/sh\nexit 0\n'
            item.size=len(body)
            item.mode=0o755
            archive.addfile(item,io.BytesIO(body))
    stream.seek(0)
    return stream

class Install(unittest.TestCase):
    def test_layout_and_reinstall(self):
        with tempfile.TemporaryDirectory() as tmp:
            home=pathlib.Path(tmp)
            (home/'bin').mkdir()
            link=home/'bin/codex'
            link.write_text('previous')
            for prefix in ('','codex-package/'):
                install(package(REQUIRED,prefix),home)
                self.assertTrue(link.is_symlink())
                for name in REQUIRED:
                    self.assertTrue((link.resolve().parent/name).is_file())
    def test_missing_helper_keeps_previous(self):
        with tempfile.TemporaryDirectory() as tmp:
            home=pathlib.Path(tmp)
            (home/'bin').mkdir()
            link=home/'bin/codex'
            link.write_text('previous')
            with self.assertRaisesRegex(ValueError,'codex-code-mode-host'):
                install(package(['codex']),home)
            self.assertEqual(link.read_text(),'previous')
    def test_reject_unsafe_archive(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaisesRegex(ValueError,'Unsafe'):
                install(package(REQUIRED,'../'),pathlib.Path(tmp))
