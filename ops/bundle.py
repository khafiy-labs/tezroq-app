"""Download official Linux releases on the Mac. Verify every asset before transfer."""
import hashlib, json, pathlib, re, shutil, sys, tarfile, urllib.request

def get(repo, tag, pattern, filename, member=None):
    api = 'https://api.github.com/repos/'+repo+'/releases/'+tag
    with urllib.request.urlopen(api, timeout=40) as res:
        release = json.load(res)
    matches = [a for a in release['assets'] if re.fullmatch(pattern, a['name'])]
    if len(matches)!=1:
        raise SystemExit(f'No unique Linux executable for {repo}: {[a["name"] for a in matches]}')
    asset = matches[0]
    digest = asset.get('digest') or ''
    if not digest.startswith('sha256:'):
        raise SystemExit('Missing GitHub digest: '+asset['name'])
    print('Downloading',asset['name'],flush=True)
    h = hashlib.sha256()
    temp = pathlib.Path(filename+'.download')
    with urllib.request.urlopen(asset['browser_download_url'],timeout=180) as src, temp.open('wb') as out:
        while chunk := src.read(1024*1024):
            h.update(chunk)
            out.write(chunk)
    if 'sha256:'+h.hexdigest()!=digest:
        raise SystemExit('Checksum mismatch')
    if member:
        with tarfile.open(temp) as tar, open(filename,'wb') as out:
            item, = [i for i in tar if i.isfile() and re.fullmatch(member,i.name)]
            with tar.extractfile(item) as src:
                shutil.copyfileobj(src,out)
        temp.unlink()
    else:
        temp.rename(filename)
    pathlib.Path(filename).chmod(0o755)

if __name__=='__main__':
    cpu = {'x86_64':'x86_64','aarch64':'arm64'}[sys.argv[1]]
    arch = 'amd64' if cpu=='x86_64' else 'arm64'
    triple = ('x86_64' if arch=='amd64' else 'aarch64')+'-unknown-linux-musl'
    if sys.argv[2:3] != ["claude"]:
        get('openai/symphony','tags/nightly',r'symphony-.*linux_'+cpu,'symphony')
        get('openai/codex','latest',r'codex-'+triple+r'\.tar\.gz','codex',r'(?:\./)?codex-'+triple)
    get('cli/cli','latest',r'gh_[0-9.]+_linux_'+arch+r'\.tar\.gz','gh',r'[^/]+/bin/gh')
