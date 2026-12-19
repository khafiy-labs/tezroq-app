"""Materialize a verified snapshot through api.github.com without Git transport."""
import base64, hashlib, json, pathlib, subprocess

def api(path):
    return json.loads(subprocess.check_output(['gh','api','repos/khafiy-labs/tezroq-app/'+path],timeout=45))

def checkout(head=None):
    head = head or api('commits/main')['sha']
    tree = api('git/trees/'+head+'?recursive=1')
    if tree['truncated']:
        raise RuntimeError('Truncated tree')
    for item in tree['tree']:
        if item['type']=='tree':
            continue
        path = pathlib.Path(item['path'])
        if path.is_absolute() or {'..','.git'} & set(path.parts) or item['mode'] not in ('100644','100755'):
            raise RuntimeError('Unsupported tree entry')
        data = base64.b64decode(api('git/blobs/'+item['sha'])['content'])
        if hashlib.sha1(b'blob '+str(len(data)).encode()+b'\0'+data).hexdigest()!=item['sha']:
            raise RuntimeError('Git object mismatch')
        path.parent.mkdir(parents=True,exist_ok=True)
        with path.open('xb') as f:
            f.write(data)
        if item['mode']=='100755':
            path.chmod(0o755)
    subprocess.run(['git','init','-b','main'],check=True)
    subprocess.run(['git','add','.'],check=True)
    subprocess.run(['git','-c','user.name=Tezroq','-c','user.email=bot@localhost','commit','-qm','Snapshot '+head],check=True)
    subprocess.run(['git','config','tezroq.source',head],check=True)

if __name__=='__main__':
    checkout()
