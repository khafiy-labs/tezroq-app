"""Install the verified Mac-downloaded release as the unprivileged service user."""
import os
import pathlib
import subprocess
import sys
import tarfile
import tempfile
import shutil

REQUIRED = ('codex', 'codex-code-mode-host', 'codex-exec-server')

def install(stream, home):
    parent = home / '.local/share/tezroq/runtimes'
    parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    root = pathlib.Path(tempfile.mkdtemp(prefix='codex-', dir=parent))
    link = home / 'bin/codex'
    try:
        with tarfile.open(fileobj=stream, mode='r|gz') as archive:
            for item in archive:
                path = pathlib.PurePosixPath(item.name)
                if item.isdir():
                    continue
                if not item.isfile() or path.is_absolute() or '..' in path.parts:
                    raise ValueError('Unsafe package path')
                dest = root / path
                dest.parent.mkdir(parents=True, exist_ok=True)
                with archive.extractfile(item) as src, dest.open('xb') as out:
                    shutil.copyfileobj(src, out)
                dest.chmod(0o700 if item.mode & 0o111 else 0o600)
        matches = list(root.rglob('bin/codex'))
        if len(matches) != 1:
            raise ValueError('Expected exactly one Codex package')
        binary = matches[0]
        for name in REQUIRED:
            component = binary.parent / name
            if not component.is_file() or not os.access(component, os.X_OK):
                raise ValueError('Missing executable: '+name)
        subprocess.run([binary, '--version'], check=True, timeout=20)
        # Publish the entire runtime together, leaving the old runtime intact.
        pending = root / 'activate'
        pending.symlink_to(binary)
        os.replace(pending, link)
    except BaseException:
        shutil.rmtree(root)
        raise
    print('Codex runtime ready:', binary.parent)

if __name__ == '__main__':
    install(sys.stdin.buffer, pathlib.Path.home())
